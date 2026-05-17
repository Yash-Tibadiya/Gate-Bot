import { NextRequest, NextResponse } from "next/server";
import { getBotEngine, BotConfig } from "@/lib/bot-engine";

export async function POST(req: NextRequest) {
  const body = await req.json();
  const { action, config } = body as { action: "start" | "stop"; config?: BotConfig };

  const engine = getBotEngine();

  try {
    if (action === "start") {
      if (!config) return NextResponse.json({ error: "Missing config" }, { status: 400 });

      const apiKey = process.env.GATE_API_KEY;
      const apiSecret = process.env.GATE_API_SECRET;
      if (!apiKey || !apiSecret) {
        return NextResponse.json(
          { error: "GATE_API_KEY and GATE_API_SECRET must be set in .env.local" },
          { status: 400 }
        );
      }

      if (engine.getState().status === "running") {
        return NextResponse.json(
          { error: "Bot is already running. Stop it first." },
          { status: 409 }
        );
      }
      await engine.start({ ...config, apiKey, apiSecret });
      return NextResponse.json({ success: true, status: engine.getState().status });
    }

    if (action === "stop") {
      engine.stop();
      return NextResponse.json({ success: true, status: engine.getState().status });
    }

    return NextResponse.json({ error: "Invalid action" }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function GET() {
  const engine = getBotEngine();
  return NextResponse.json(engine.getState());
}
