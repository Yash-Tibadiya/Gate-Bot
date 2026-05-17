import CryptoJS from "crypto-js";
import axios, { AxiosInstance } from "axios";

const BASE_URL = "https://api.gateio.ws/api/v4";

export interface SpotOrder {
  id?: string;
  text?: string;
  currency_pair: string;
  type: "limit" | "market";
  side: "buy" | "sell";
  amount: string;
  price?: string;
  time_in_force?: "gtc" | "ioc" | "poc" | "fok";
}

export interface OrderResponse {
  id: string;
  text: string;
  create_time: string;
  update_time: string;
  currency_pair: string;
  status: "open" | "closed" | "cancelled";
  type: "limit" | "market";
  side: "buy" | "sell";
  amount: string;
  price: string;
  fill_price: string;
  left: string;
  filled_total: string;
  avg_deal_price: string;
  fee: string;
  fee_currency: string;
}

export interface SpotTicker {
  currency_pair: string;
  last: string;
  lowest_ask: string;
  highest_bid: string;
  change_percentage: string;
  base_volume: string;
  quote_volume: string;
  high_24h: string;
  low_24h: string;
}

export interface CurrencyPair {
  id: string;
  base: string;
  quote: string;
  fee: string;
  min_quote_amount: string;
  amount_precision: number;
  precision: number;
  trade_status: string;
  min_base_amount?: string;
}

function sign(
  method: string,
  path: string,
  queryString: string,
  body: string,
  timestamp: number,
  secret: string
): string {
  const bodyHash = CryptoJS.SHA512(body).toString(CryptoJS.enc.Hex);
  const signString = `${method}\n${path}\n${queryString}\n${bodyHash}\n${timestamp}`;
  return CryptoJS.HmacSHA512(signString, secret).toString(CryptoJS.enc.Hex);
}

export class GateIOClient {
  private client: AxiosInstance;
  private apiKey: string;
  private apiSecret: string;

  constructor(apiKey: string, apiSecret: string) {
    this.apiKey = apiKey;
    this.apiSecret = apiSecret;
    this.client = axios.create({ baseURL: BASE_URL, timeout: 10000 });
  }

  private getHeaders(method: string, path: string, queryString = "", body = "") {
    const timestamp = Math.floor(Date.now() / 1000);
    // Gate.io v4: signature URL must include the /api/v4 prefix
    const signature = sign(method, `/api/v4${path}`, queryString, body, timestamp, this.apiSecret);
    return {
      "Content-Type": "application/json",
      KEY: this.apiKey,
      SIGN: signature,
      Timestamp: String(timestamp),
    };
  }

  async getTicker(pair: string): Promise<SpotTicker> {
    const gatePair = pair.replace("/", "_");
    const path = `/spot/tickers`;
    const qs = `currency_pair=${gatePair}`;
    // Public endpoint — no auth needed
    const res = await this.client.get(`${path}?${qs}`);
    return res.data[0] as SpotTicker;
  }

  async getCurrencyPair(pair: string): Promise<CurrencyPair> {
    const gatePair = pair.replace("/", "_");
    const path = `/spot/currency_pairs/${gatePair}`;
    // Public endpoint — no auth needed
    const res = await this.client.get(path);
    return res.data as CurrencyPair;
  }

  async placeOrder(order: SpotOrder): Promise<OrderResponse> {
    const path = `/spot/orders`;
    const body = JSON.stringify(order);
    const headers = this.getHeaders("POST", path, "", body);
    try {
      const res = await this.client.post(path, order, { headers });
      return res.data as OrderResponse;
    } catch (err: any) {
      const data = err?.response?.data;
      const msg = data?.message || data?.label || err.message;
      throw new Error(`Gate.io order error: ${msg} | sent: ${body}`);
    }
  }

  async getOrder(orderId: string, pair: string): Promise<OrderResponse> {
    const gatePair = pair.replace("/", "_");
    const path = `/spot/orders/${orderId}`;
    const qs = `currency_pair=${gatePair}`;
    const headers = this.getHeaders("GET", path, qs);
    const res = await this.client.get(`${path}?${qs}`, { headers });
    return res.data as OrderResponse;
  }

  async cancelOrder(orderId: string, pair: string): Promise<OrderResponse> {
    const gatePair = pair.replace("/", "_");
    const path = `/spot/orders/${orderId}`;
    const qs = `currency_pair=${gatePair}`;
    const headers = this.getHeaders("DELETE", path, qs);
    const res = await this.client.delete(`${path}?${qs}`, { headers });
    return res.data as OrderResponse;
  }

  async placePriceTrigger(params: {
    pair: string;
    triggerPrice: string;
    rule: "<=" | ">=";
    side: "buy" | "sell";
    amount: string;
    execPrice: string;
    expirationSec?: number;
  }): Promise<{ id: number }> {
    const gatePair = params.pair.replace("/", "_");
    const body = {
      trigger: {
        price: params.triggerPrice,
        rule: params.rule,
        expiration: params.expirationSec ?? 86400,
      },
      put: {
        type: "limit",
        side: params.side,
        price: params.execPrice,
        amount: params.amount,
        account: "normal",
        time_in_force: "gtc",
      },
      market: gatePair,
    };
    const path = `/spot/price_orders`;
    const json = JSON.stringify(body);
    const headers = this.getHeaders("POST", path, "", json);
    try {
      const res = await this.client.post(path, body, { headers });
      return res.data as { id: number };
    } catch (err: any) {
      const data = err?.response?.data;
      const msg = data?.message || data?.label || err.message;
      throw new Error(`Gate.io trigger error: ${msg} | sent: ${json}`);
    }
  }

  async getPriceTrigger(id: string | number): Promise<{ id: number; status: string; fired_order_id?: string }> {
    const path = `/spot/price_orders/${id}`;
    const headers = this.getHeaders("GET", path);
    const res = await this.client.get(path, { headers });
    return res.data;
  }

  async cancelPriceTrigger(id: string | number): Promise<void> {
    const path = `/spot/price_orders/${id}`;
    const headers = this.getHeaders("DELETE", path);
    try {
      await this.client.delete(path, { headers });
    } catch (err: any) {
      // 400 with label "AUTO_TRIGGER_NOT_FOUND" or already terminated → fine to ignore.
      // Anything else, re-throw so we can see it.
      const label = err?.response?.data?.label || "";
      const status = err?.response?.status;
      const terminal = ["AUTO_TRIGGER_NOT_FOUND", "ORDER_NOT_FOUND", "ORDER_FINISHED"];
      if (status === 404 || terminal.includes(label)) return;
      const msg = err?.response?.data?.message || label || err.message;
      throw new Error(`cancelPriceTrigger(${id}) failed: ${msg}`);
    }
  }

  async getSpotBalance(currency: string): Promise<string> {
    const path = `/spot/accounts`;
    const qs = `currency=${currency}`;
    const headers = this.getHeaders("GET", path, qs);
    const res = await this.client.get(`${path}?${qs}`, { headers });
    const accounts: Array<{ currency: string; available: string }> = res.data;
    const account = accounts.find((a) => a.currency === currency);
    return account?.available ?? "0";
  }
}

// Singleton map per API key combo
const clients = new Map<string, GateIOClient>();

export function getGateClient(apiKey: string, apiSecret: string): GateIOClient {
  const key = `${apiKey}:${apiSecret}`;
  if (!clients.has(key)) {
    clients.set(key, new GateIOClient(apiKey, apiSecret));
  }
  return clients.get(key)!;
}
