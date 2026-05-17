import { GateIOClient, OrderResponse } from "./gateio";
import { EventEmitter } from "events";

// Tunables for the limit-order cycle.
const BUY_FILL_GRACE_MS = 3000;  // let a limit buy rest this long before chasing price
const ORDER_POLL_MS = 1000;      // status-poll cadence while a buy is resting
const SELL_POLL_MS = 1500;       // status-poll cadence while the profit sell is resting
const DUST = 1e-12;              // treat base-coin fills below this as nothing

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
  constructor() {
    super();
    this.setMaxListeners(50);
  }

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
        if (this.stopRequested || err?.message === "Bot stopped") {
          this.state.status = "stopped";
          this.cycleActive = false;
          this.emit("statusChange", this.state);
          this.disconnectWs();
          return;
        }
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
    const gatePair = config.pair.replace("/", "_");

    // --- LIMIT BUY at the running price; chase price if it doesn't fill ---
    const buy = await this.limitBuyAtRunningPrice(gatePair, config.orderSizeUSD);
    if (!buy) return; // stop requested before a fill

    const buyRecord: TradeRecord = {
      id: `${cycleId}-buy`,
      cycleId,
      timestamp: Date.now(),
      side: "buy",
      price: buy.entryPrice,
      amount: buy.netBase,
      usdValue: buy.usdValue,
      status: "closed",
      orderId: buy.orderId,
    };

    this.state.trades.push(buyRecord);
    this.state.volumeCompleted += buy.usdValue;
    this.state.currentCycleEntry = buy.entryPrice;
    this.emit("tradeUpdate", buyRecord);
    this.emit("volumeUpdate", this.state.volumeCompleted);

    // --- LIMIT SELL at entry + TP; market-sell if price falls to entry - SL ---
    const tpPrice = this.roundTo(buy.entryPrice + config.takeProfit, this.pricePrecision);
    const slPrice = buy.entryPrice - config.stopLoss;

    const sellRecord = await this.sellAtProfitOrStopLoss(
      cycleId,
      gatePair,
      buy.netBase,
      buy.entryPrice,
      tpPrice,
      slPrice,
    );

    this.state.trades.push(sellRecord);
    this.state.volumeCompleted += sellRecord.usdValue;
    this.state.totalPnl += sellRecord.pnl ?? 0;
    this.state.currentOrderId = undefined;
    this.state.currentCycleEntry = undefined;
    this.emit("tradeUpdate", sellRecord);
    this.emit("volumeUpdate", this.state.volumeCompleted);
  }

  /** Latest WS price, falling back to a REST ticker if the socket is cold. */
  private async getLivePrice(): Promise<number> {
    if (this.currentPrice > 0) return this.currentPrice;
    const ticker = await this.client!.getTicker(this.state.config!.pair);
    this.currentPrice = parseFloat(ticker.last);
    return this.currentPrice;
  }

  /** Filled base/quote/avg-price summary for an order response. */
  private fillsOf(o: OrderResponse): { base: number; quote: number; avg: number } {
    const quote = parseFloat(o.filled_total || "0");
    const avg = parseFloat(o.avg_deal_price || o.fill_price || "0");
    let base = avg > 0 ? quote / avg : 0;
    if (base === 0) {
      const amt = parseFloat(o.amount || "0");
      const left = parseFloat(o.left || "0");
      base = Math.max(0, amt - left);
    }
    return { base, quote, avg };
  }

  /** Cancel an order only if it is still resting (open). */
  private async cancelIfOpen(orderId: string) {
    try {
      const o = await this.client!.getOrder(orderId, this.state.config!.pair);
      if (o.status === "open") {
        await this.client!.cancelOrder(orderId, this.state.config!.pair);
      }
    } catch (err) {
      console.error("[bot] cancel failed", orderId, err);
    }
  }

  /**
   * Place a limit BUY at the current running price. If it hasn't fully filled
   * within BUY_FILL_GRACE_MS, cancel it: keep any partial fill, otherwise
   * restart the buy at the new running price.
   */
  private async limitBuyAtRunningPrice(
    gatePair: string,
    orderSizeUSD: number,
  ): Promise<{ entryPrice: number; netBase: number; usdValue: number; orderId: string } | null> {
    const config = this.state.config!;
    const baseCurrency = config.pair.split("/")[0];

    while (!this.stopRequested) {
      const price = this.roundTo(await this.getLivePrice(), this.pricePrecision);
      const baseAmount = this.floorTo(orderSizeUSD / price, this.amountPrecision);

      const placed = await this.client!.placeOrder({
        currency_pair: gatePair,
        type: "limit",
        side: "buy",
        price: String(price),
        amount: String(baseAmount),
        time_in_force: "gtc",
      });
      this.state.currentOrderId = placed.id;

      // Give it a brief window to fill at the set price.
      let order = placed;
      if (order.status !== "closed") {
        const deadline = Date.now() + BUY_FILL_GRACE_MS;
        while (Date.now() < deadline && !this.stopRequested) {
          await this.sleep(ORDER_POLL_MS);
          order = await this.client!.getOrder(placed.id, config.pair);
          if (order.status === "closed") break;
        }
      }

      if (this.stopRequested) {
        await this.cancelIfOpen(placed.id);
        return null;
      }

      if (order.status !== "closed") {
        // Didn't fill in time — cancel and read back whatever (if anything) filled.
        await this.cancelIfOpen(placed.id);
        order = await this.client!.getOrder(placed.id, config.pair);
      }

      const f = this.fillsOf(order);
      if (f.base <= DUST) {
        continue; // nothing filled — chase the fresh running price
      }

      // Gate.io takes the buy fee out of the base coin. Subtract it if it was
      // paid in base; otherwise apply a 0.2% buffer so we never oversell.
      const feePaid = parseFloat(order.fee || "0");
      const feeCurrency = order.fee_currency || "";
      const netBase = feePaid > 0
        ? (feeCurrency === baseCurrency ? f.base - feePaid : f.base)
        : f.base * 0.998;

      return {
        entryPrice: f.avg > 0 ? f.avg : price,
        netBase: this.floorTo(netBase, this.amountPrecision),
        usdValue: f.quote || f.base * price,
        orderId: placed.id,
      };
    }
    return null;
  }

  /**
   * Rest a limit SELL at entry + TP. The profit sell sits ABOVE entry and the
   * stop sits BELOW it, so a single price move can only trigger one of them.
   * If price falls to the stop, pull the sell and market-dump to cut the loss.
   */
  private async sellAtProfitOrStopLoss(
    cycleId: number,
    gatePair: string,
    baseAmount: number,
    entryPrice: number,
    tpPrice: number,
    slPrice: number,
  ): Promise<TradeRecord> {
    const config = this.state.config!;

    const sell = await this.client!.placeOrder({
      currency_pair: gatePair,
      type: "limit",
      side: "sell",
      price: String(tpPrice),
      amount: String(baseAmount),
      time_in_force: "gtc",
    });
    this.state.currentOrderId = sell.id;

    while (true) {
      if (this.stopRequested) {
        await this.cancelIfOpen(sell.id);
        throw new Error("Bot stopped");
      }

      const order = await this.client!.getOrder(sell.id, config.pair);
      if (order.status === "closed") {
        const f = this.fillsOf(order);
        const base = f.base || baseAmount;
        return {
          id: `${cycleId}-sell`,
          cycleId,
          timestamp: Date.now(),
          side: "sell",
          price: f.avg || tpPrice,
          amount: base,
          usdValue: f.quote,
          status: "tp_hit",
          orderId: sell.id,
          pnl: f.quote - entryPrice * base,
        };
      }

      if (this.currentPrice > 0 && this.currentPrice <= slPrice) {
        // Stop-loss: pull the resting profit sell and dump at market.
        await this.cancelIfOpen(sell.id);
        const canceled = await this.client!.getOrder(sell.id, config.pair);
        const already = this.fillsOf(canceled); // ~0 on a downward move
        const remaining = this.floorTo(baseAmount - already.base, this.amountPrecision);

        let mkt: OrderResponse | null = null;
        if (remaining > DUST) {
          mkt = await this.client!.placeOrder({
            currency_pair: gatePair,
            type: "market",
            side: "sell",
            amount: String(remaining),
            time_in_force: "ioc",
          });
        }
        const mf = mkt ? this.fillsOf(mkt) : { base: 0, quote: 0, avg: 0 };

        const totalBase = already.base + mf.base || baseAmount;
        const totalQuote = already.quote + mf.quote;
        return {
          id: `${cycleId}-sell`,
          cycleId,
          timestamp: Date.now(),
          side: "sell",
          price: totalBase > 0 ? totalQuote / totalBase : this.currentPrice,
          amount: totalBase,
          usdValue: totalQuote,
          status: "sl_hit",
          orderId: mkt?.id ?? sell.id,
          pnl: totalQuote - entryPrice * totalBase,
        };
      }

      await this.sleep(SELL_POLL_MS);
    }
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
