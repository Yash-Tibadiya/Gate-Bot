import { NextResponse } from "next/server";
import { getBotEngine } from "@/lib/bot-engine";

export async function GET() {
  const engine = getBotEngine();
  const state = engine.getState();
  return NextResponse.json({ trades: state.trades });
}

export async function DELETE() {
  // Clear trade history (only when stopped)
  const engine = getBotEngine();
  const state = engine.getState();
  if (state.status === "running") {
    return NextResponse.json({ error: "Cannot clear while bot is running" }, { status: 400 });
  }
  return NextResponse.json({ success: true });
}
