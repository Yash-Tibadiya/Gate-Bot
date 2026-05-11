import { NextResponse } from "next/server";
import { getBotEngine } from "@/lib/bot-engine";

export async function GET() {
  const engine = getBotEngine();
  const state = engine.getState();
  return NextResponse.json({
    status: state.status,
    volumeCompleted: state.volumeCompleted,
    volumeTarget: state.config?.volumeTarget ?? 0,
    cycleCount: state.cycleCount,
    totalPnl: state.totalPnl,
    tradeCount: state.trades.length,
    errorMessage: state.errorMessage,
    startTime: state.startTime,
    trades: state.trades.slice(-50), // last 50 trades
  });
}
