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

    // Gate.io market BUY: `amount` is the QUOTE currency amount (USDT).
    // Round to 2 decimals (standard USDT precision).
    const quoteAmount = this.roundTo(config.orderSizeUSD, 2);

    const buyOrderRes = await this.client!.placeOrder({
      currency_pair: gatePair,
      type: "market",
      side: "buy",
      amount: String(quoteAmount),
      time_in_force: "ioc",
    });

    const filledBuyPrice = parseFloat(buyOrderRes.avg_deal_price || buyOrderRes.fill_price || String(buyPrice));
    const filledTotal = parseFloat(buyOrderRes.filled_total || String(quoteAmount));

    // Base coin received (gross, before fee)
    const grossBase = filledBuyPrice > 0 ? filledTotal / filledBuyPrice : 0;

    // Gate.io takes trading fee out of the BASE coin on a market buy.
    // Subtract the fee if it was paid in base currency; otherwise (e.g. paid in GT/POINT) no deduction.
    const baseCurrency = config.pair.split("/")[0];
    const feePaid = parseFloat(buyOrderRes.fee || "0");
    const feeCurrency = buyOrderRes.fee_currency || "";
    // If fee info is missing, apply a safety 0.2% buffer so we never oversell.
    const netBase = feePaid > 0
      ? (feeCurrency === baseCurrency ? grossBase - feePaid : grossBase)
      : grossBase * 0.998;

    // Round DOWN to amount precision — never sell more than we hold.
    const filledAmount = this.floorTo(netBase, this.amountPrecision);
    const buyUsdValue = filledTotal || (filledAmount * filledBuyPrice);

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
    // Limit sell price for the SL trigger order — placed below trigger so it fills
    // (acts as market-on-stop). Slip = max(SL * 0.5, 1 tick).
    const tickSize = Math.pow(10, -this.pricePrecision);
    const slExecPrice = this.roundTo(
      Math.max(slTrigger - Math.max(config.stopLoss * 0.5, tickSize * 5), tickSize),
      this.pricePrecision,
    );

    const tpOrderRes = await this.client!.placeOrder({
      currency_pair: gatePair,
      type: "limit",
      side: "sell",
      amount: String(filledAmount),
      price: String(tpPrice),
      time_in_force: "gtc",
    });

    this.state.currentOrderId = tpOrderRes.id;

    // --- PLACE SL PRICE-TRIGGERED ORDER ---
    let slTriggerId: number | null = null;
    try {
      const trigger = await this.client!.placePriceTrigger({
        pair: config.pair,
        triggerPrice: String(slTrigger),
        rule: "<=",
        side: "sell",
        amount: String(filledAmount),
        execPrice: String(slExecPrice),
      });
      slTriggerId = trigger.id;
    } catch (err) {
      // If trigger placement fails, cancel the TP and abort the cycle
      try { await this.client!.cancelOrder(tpOrderRes.id, config.pair); } catch {}
      throw err;
    }

    // --- WAIT FOR EITHER TO FIRE ---
    const sellRecord = await this.waitForExit(
      cycleId,
      tpOrderRes.id,
      slTriggerId,
      filledBuyPrice,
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

  private async waitForExit(
    cycleId: number,
    tpOrderId: string,
    slTriggerId: number,
    entryPrice: number,
    gatePair: string,
  ): Promise<TradeRecord> {
    const config = this.state.config!;

    return new Promise((resolve, reject) => {
      const interval = setInterval(async () => {
        if (this.stopRequested) {
          clearInterval(interval);
          try { await this.client!.cancelOrder(tpOrderId, config.pair); } catch {}
          try { await this.client!.cancelPriceTrigger(slTriggerId); } catch {}
          reject(new Error("Bot stopped"));
          return;
        }

        try {
          // 1) Check if the TP limit filled
          const tpOrder = await this.client!.getOrder(tpOrderId, config.pair);
          if (tpOrder.status === "closed") {
            clearInterval(interval);
            try { await this.client!.cancelPriceTrigger(slTriggerId); } catch {}

            const sellPrice = parseFloat(tpOrder.avg_deal_price || tpOrder.price);
            const filledBase = parseFloat(tpOrder.amount);
            resolve({
              id: `${cycleId}-sell`,
              cycleId,
              timestamp: Date.now(),
              side: "sell",
              price: sellPrice,
              amount: filledBase,
              usdValue: filledBase * sellPrice,
              status: "tp_hit",
              orderId: tpOrderId,
              pnl: (sellPrice - entryPrice) * filledBase,
            });
            return;
          }

          // 2) Check if the SL trigger fired
          const trigger = await this.client!.getPriceTrigger(slTriggerId);
          if (trigger.status === "finish" || trigger.status === "succeeded") {
            clearInterval(interval);
            try { await this.client!.cancelOrder(tpOrderId, config.pair); } catch {}

            // Pull the fired order to get actual fill price
            let sellPrice = this.currentPrice;
            let filledBase = 0;
            if (trigger.fired_order_id) {
              try {
                const firedOrder = await this.client!.getOrder(trigger.fired_order_id, config.pair);
                sellPrice = parseFloat(firedOrder.avg_deal_price || firedOrder.fill_price || firedOrder.price);
                filledBase = parseFloat(firedOrder.amount);
              } catch {}
            }
            resolve({
              id: `${cycleId}-sell`,
              cycleId,
              timestamp: Date.now(),
              side: "sell",
              price: sellPrice,
              amount: filledBase,
              usdValue: filledBase * sellPrice,
              status: "sl_hit",
              orderId: trigger.fired_order_id ?? String(slTriggerId),
              pnl: (sellPrice - entryPrice) * filledBase,
            });
          }
        } catch (err: any) {
          if (err?.response?.status === 429) return;
          clearInterval(interval);
          reject(err);
        }
      }, 1000);
    });
  }

  private roundTo(value: number, decimals: number): number {
    const factor = Math.pow(10, decimals);
    return Math.round(value * factor) / factor;
  }

  private floorTo(value: number, decimals: number): number {
    const factor = Math.pow(10, decimals);
    return Math.floor(value * factor) / factor;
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
