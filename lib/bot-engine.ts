import { GateIOClient } from "./gateio";
import { EventEmitter } from "events";

export type BotStatus = "idle" | "running" | "paused" | "stopped" | "completed" | "error";
export type TradeStatus = "pending" | "tp_hit" | "sl_hit" | "cancelled";
export type TradeSide = "buy" | "sell";

export interface BotConfig {
  apiKey: string;
  apiSecret: string;
  pair: string;          // e.g. "BTC/USDT"
  orderSizeUSD: number;  // e.g. 200
  volumeTarget: number;  // e.g. 10000
  takeProfit: number;    // e.g. 0.1 (absolute price offset)
  stopLoss: number;      // e.g. 0.5 (absolute price offset)
}

export interface TradeRecord {
  id: string;
  cycleId: number;
  timestamp: number;
  side: TradeSide;
  price: number;
  amount: number;        // base coin amount
  usdValue: number;
  status: TradeStatus | "open" | "closed";
  orderId?: string;
  pnl?: number;
}

export interface BotState {
  status: BotStatus;
  config: BotConfig | null;
  volumeCompleted: number;
  trades: TradeRecord[];
  cycleCount: number;
  currentCycleEntry?: number;
  currentOrderId?: string;
  errorMessage?: string;
  startTime?: number;
  totalPnl: number;
}

class BotEngine extends EventEmitter {
  private state: BotState = {
    status: "idle",
    config: null,
    volumeCompleted: 0,
    trades: [],
    cycleCount: 0,
    totalPnl: 0,
  };

  private client: GateIOClient | null = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private priceWs: any = null;
  private currentPrice: number = 0;
  private cycleActive = false;
  private stopRequested = false;
  private pricePrecision = 2;
  private amountPrecision = 6;

  getState(): BotState {
    return { ...this.state, trades: [...this.state.trades] };
  }

  async start(config: BotConfig) {
    if (this.state.status === "running") throw new Error("Bot already running");

    this.stopRequested = false;
    this.state = {
      status: "running",
      config,
      volumeCompleted: 0,
      trades: [],
      cycleCount: 0,
      totalPnl: 0,
      startTime: Date.now(),
    };

    const { GateIOClient } = await import("./gateio");
    this.client = new GateIOClient(config.apiKey, config.apiSecret);

    await this.fetchPrecision();
    await this.connectPriceWebSocket();
    await this.waitForFirstPrice();
    this.runCycles();
  }

  stop() {
    this.stopRequested = true;
    this.state.status = "stopped";
    this.disconnectWs();
    this.emit("statusChange", this.state);
  }

  private async fetchPrecision() {
    if (!this.client || !this.state.config) return;
    try {
      const info = await this.client.getCurrencyPair(this.state.config.pair);
      this.pricePrecision = info.precision;
      this.amountPrecision = info.amount_precision;
    } catch {
      // keep defaults
    }
  }

  private connectPriceWebSocket() {
    return new Promise<void>((resolve) => {
      const pair = this.state.config!.pair.replace("/", "_");

      const WebSocket = require("ws");
      const ws = new WebSocket("wss://api.gateio.ws/ws/v4/");
      this.priceWs = ws;

      ws.on("open", () => {
        ws.send(JSON.stringify({
          time: Math.floor(Date.now() / 1000),
          channel: "spot.tickers",
          event: "subscribe",
          payload: [pair],
        }));
        resolve();
      });

      ws.on("message", (data: Buffer) => {
        try {
          const msg = JSON.parse(data.toString());
          if (msg.event === "update" && msg.result?.last) {
            this.currentPrice = parseFloat(msg.result.last);
            this.emit("priceUpdate", this.currentPrice);
          }
        } catch {}
      });

      ws.on("error", () => resolve());
      ws.on("close", () => {
        if (!this.stopRequested) {
          setTimeout(() => this.connectPriceWebSocket(), 2000);
        }
      });
    });
  }

  private waitForFirstPrice(): Promise<void> {
    return new Promise((resolve) => {
      if (this.currentPrice > 0) return resolve();
      // fallback: fetch via REST
      const fetchRest = async () => {
        try {
          const ticker = await this.client!.getTicker(this.state.config!.pair);
          this.currentPrice = parseFloat(ticker.last);
        } catch {}
        resolve();
      };
      const listener = () => { this.removeListener("priceUpdate", listener); resolve(); };
      this.on("priceUpdate", listener);
      setTimeout(() => { this.removeListener("priceUpdate", listener); fetchRest(); }, 3000);
    });
  }

  private disconnectWs() {
    if (this.priceWs) {
      try { (this.priceWs as any).close(); } catch {}
      this.priceWs = null;
    }
  }

  private async runCycles() {
    while (!this.stopRequested && this.state.volumeCompleted < this.state.config!.volumeTarget) {
      this.cycleActive = true;
      try {
        await this.executeCycle();
      } catch (err: any) {
        this.state.status = "error";
        this.state.errorMessage = err.message ?? String(err);
        this.emit("statusChange", this.state);
        this.disconnectWs();
        return;
      }
      // small delay between cycles to avoid rate limits
      await this.sleep(500);
    }

    if (this.state.volumeCompleted >= this.state.config!.volumeTarget) {
      this.state.status = "completed";
    }
    this.cycleActive = false;
    this.disconnectWs();
    this.emit("statusChange", this.state);
  }

  private async executeCycle() {
    const config = this.state.config!;
    this.state.cycleCount++;
    const cycleId = this.state.cycleCount;

    // --- BUY ---
    if (this.currentPrice === 0) {
      const ticker = await this.client!.getTicker(config.pair);
      this.currentPrice = parseFloat(ticker.last);
    }

    const buyPrice = this.currentPrice;
    const gatePair = config.pair.replace("/", "_");
    const baseAmount = this.roundTo(config.orderSizeUSD / buyPrice, this.amountPrecision);

    const buyOrderRes = await this.client!.placeOrder({
      currency_pair: gatePair,
      type: "market",
      side: "buy",
      amount: String(baseAmount),
    });

    const filledBuyPrice = parseFloat(buyOrderRes.avg_deal_price || buyOrderRes.price || String(buyPrice));
    const filledAmount = parseFloat(buyOrderRes.amount);
    const buyUsdValue = filledAmount * filledBuyPrice;

    const buyRecord: TradeRecord = {
      id: `${cycleId}-buy`,
      cycleId,
      timestamp: Date.now(),
      side: "buy",
      price: filledBuyPrice,
      amount: filledAmount,
      usdValue: buyUsdValue,
      status: "closed",
      orderId: buyOrderRes.id,
    };

    this.state.trades.push(buyRecord);
    this.state.volumeCompleted += buyUsdValue;
    this.state.currentCycleEntry = filledBuyPrice;
    this.emit("tradeUpdate", buyRecord);
    this.emit("volumeUpdate", this.state.volumeCompleted);

    // --- PLACE TP LIMIT SELL ---
    const tpPrice = this.roundTo(filledBuyPrice + config.takeProfit, this.pricePrecision);
    const slTrigger = this.roundTo(filledBuyPrice - config.stopLoss, this.pricePrecision);

    const tpOrderRes = await this.client!.placeOrder({
      currency_pair: gatePair,
      type: "limit",
      side: "sell",
      amount: String(filledAmount),
      price: String(tpPrice),
      time_in_force: "gtc",
    });

    this.state.currentOrderId = tpOrderRes.id;

    // --- MONITOR PRICE FOR SL ---
    const sellRecord = await this.monitorForExit(
      cycleId,
      tpOrderRes.id,
      filledAmount,
      filledBuyPrice,
      tpPrice,
      slTrigger,
      gatePair,
    );

    this.state.trades.push(sellRecord);
    this.state.volumeCompleted += sellRecord.usdValue;
    this.state.totalPnl += sellRecord.pnl ?? 0;
    this.state.currentOrderId = undefined;
    this.state.currentCycleEntry = undefined;
    this.emit("tradeUpdate", sellRecord);
    this.emit("volumeUpdate", this.state.volumeCompleted);
  }

  private async monitorForExit(
    cycleId: number,
    tpOrderId: string,
    amount: number,
    entryPrice: number,
    tpPrice: number,
    slPrice: number,
    gatePair: string,
  ): Promise<TradeRecord> {
    const config = this.state.config!;

    return new Promise((resolve, reject) => {
      const checkInterval = setInterval(async () => {
        if (this.stopRequested) {
          clearInterval(checkInterval);
          try { await this.client!.cancelOrder(tpOrderId, config.pair); } catch {}
          reject(new Error("Bot stopped"));
          return;
        }

        try {
          // First: check if TP order was filled on exchange
          const tpOrder = await this.client!.getOrder(tpOrderId, config.pair);
          if (tpOrder.status === "closed") {
            clearInterval(checkInterval);
            const sellPrice = parseFloat(tpOrder.avg_deal_price || tpOrder.price);
            const usdValue = parseFloat(tpOrder.amount) * sellPrice;
            const pnl = (sellPrice - entryPrice) * parseFloat(tpOrder.amount);
            resolve({
              id: `${cycleId}-sell`,
              cycleId,
              timestamp: Date.now(),
              side: "sell",
              price: sellPrice,
              amount: parseFloat(tpOrder.amount),
              usdValue,
              status: "tp_hit",
              orderId: tpOrderId,
              pnl,
            });
            return;
          }

          // Second: check SL via current price
          if (this.currentPrice > 0 && this.currentPrice <= slPrice) {
            clearInterval(checkInterval);
            try { await this.client!.cancelOrder(tpOrderId, config.pair); } catch {}
            // place market sell
            const slOrderRes = await this.client!.placeOrder({
              currency_pair: gatePair,
              type: "market",
              side: "sell",
              amount: String(amount),
            });
            const sellPrice = parseFloat(slOrderRes.avg_deal_price || slOrderRes.price || String(this.currentPrice));
            const usdValue = parseFloat(slOrderRes.amount) * sellPrice;
            const pnl = (sellPrice - entryPrice) * parseFloat(slOrderRes.amount);
            resolve({
              id: `${cycleId}-sell`,
              cycleId,
              timestamp: Date.now(),
              side: "sell",
              price: sellPrice,
              amount: parseFloat(slOrderRes.amount),
              usdValue,
              status: "sl_hit",
              orderId: slOrderRes.id,
              pnl,
            });
          }
        } catch (err: any) {
          if (err?.response?.status === 429) return; // rate limit, retry
          clearInterval(checkInterval);
          reject(err);
        }
      }, 1000);
    });
  }

  private roundTo(value: number, decimals: number): number {
    const factor = Math.pow(10, decimals);
    return Math.round(value * factor) / factor;
  }

  private sleep(ms: number) {
    return new Promise((r) => setTimeout(r, ms));
  }
}

// Global singleton for the bot engine
declare global {
  // eslint-disable-next-line no-var
  var __botEngine: BotEngine | undefined;
}

export function getBotEngine(): BotEngine {
  if (!globalThis.__botEngine) {
    globalThis.__botEngine = new BotEngine();
  }
  return globalThis.__botEngine;
}
