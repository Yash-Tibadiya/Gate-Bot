import { NextRequest, NextResponse } from "next/server";
import { getGateClient } from "@/lib/gateio";

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const pair = searchParams.get("pair") ?? "BTC/USDT";
  const apiKey = searchParams.get("apiKey") ?? "";
  const apiSecret = searchParams.get("apiSecret") ?? "";

  try {
    const client = getGateClient(apiKey, apiSecret);
    const ticker = await client.getTicker(pair);
    return NextResponse.json({
      pair,
      last: ticker.last,
      ask: ticker.lowest_ask,
      bid: ticker.highest_bid,
      high24h: ticker.high_24h,
      low24h: ticker.low_24h,
      changePercent: ticker.change_percentage,
      volume24h: ticker.quote_volume,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
