"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import dynamic from "next/dynamic";
import SettingsPanel from "@/components/SettingsPanel";
import StatsPanel from "@/components/StatsPanel";
import TradeTable from "@/components/TradeTable";
import { BotConfig, TradeRecord } from "@/lib/bot-engine";
import { Bot, RefreshCw } from "lucide-react";

const PriceChart = dynamic(() => import("@/components/PriceChart"), { ssr: false });

interface BotStateSnapshot {
  status: string;
  volumeCompleted: number;
  volumeTarget: number;
  cycleCount: number;
  totalPnl: number;
  tradeCount: number;
  errorMessage?: string;
  startTime?: number;
  trades: TradeRecord[];
  config?: BotConfig;
}

const INITIAL_STATE: BotStateSnapshot = {
  status: "idle",
  volumeCompleted: 0,
  volumeTarget: 0,
  cycleCount: 0,
  totalPnl: 0,
  tradeCount: 0,
  trades: [],
};

export default function Dashboard() {
  const [botState, setBotState] = useState<BotStateSnapshot>(INITIAL_STATE);
  const [currentPrice, setCurrentPrice] = useState(0);
  const [activePair, setActivePair] = useState("BTC/USDT");
  const [isLoading, setIsLoading] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const pollStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/status");
      if (!res.ok) return;
      const data = await res.json();
      setBotState(data);
    } catch {}
  }, []);

  // Poll bot status every 2 seconds
  useEffect(() => {
    pollStatus();
    pollRef.current = setInterval(pollStatus, 2000);
    return () => { if (pollRef.current) clearInterval(pollRef.current); };
  }, [pollStatus]);

  // WebSocket for live price display
  useEffect(() => {
    const connectWs = () => {
      const gatePair = activePair.replace("/", "_");
      const ws = new WebSocket("wss://api.gateio.ws/ws/v4/");
      wsRef.current = ws;

      ws.onopen = () => {
        ws.send(JSON.stringify({
          time: Math.floor(Date.now() / 1000),
          channel: "spot.tickers",
          event: "subscribe",
          payload: [gatePair],
        }));
      };

      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data);
          if (msg.event === "update" && msg.result?.last) {
            setCurrentPrice(parseFloat(msg.result.last));
          }
        } catch {}
      };

      ws.onclose = () => setTimeout(connectWs, 3000);
    };

    connectWs();
    return () => wsRef.current?.close();
  }, [activePair]);

  const handleStart = async (config: BotConfig) => {
    setIsLoading(true);
    setActivePair(config.pair);
    try {
      const res = await fetch("/api/bot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "start", config }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      await pollStatus();
    } catch (err: any) {
      setBotState((prev) => ({ ...prev, status: "error", errorMessage: err.message }));
    } finally {
      setIsLoading(false);
    }
  };

  const handleStop = async () => {
    setIsLoading(true);
    try {
      await fetch("/api/bot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "stop" }),
      });
      await pollStatus();
    } finally {
      setIsLoading(false);
    }
  };

  const isRunning = botState.status === "running";

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      {/* Header */}
      <header className="border-b border-zinc-800 bg-zinc-900/80 backdrop-blur-sm sticky top-0 z-50">
        <div className="max-w-[1600px] mx-auto px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-linear-to-br from-blue-500 to-emerald-500 flex items-center justify-center">
              <Bot size={20} className="text-white" />
            </div>
            <div>
              <h1 className="text-lg font-bold text-white leading-none">GateIO Volume Bot</h1>
              <p className="text-xs text-zinc-500 mt-0.5">Automated volume generation · Spot trading</p>
            </div>
          </div>

          <div className="flex items-center gap-4">
            {/* Live price badge */}
            <div className="flex items-center gap-2 bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-1.5">
              <div className={`w-2 h-2 rounded-full ${currentPrice > 0 ? "bg-emerald-400 animate-pulse" : "bg-zinc-600"}`} />
              <span className="text-sm font-mono font-semibold">
                {currentPrice > 0
                  ? `${activePair}  $${currentPrice.toLocaleString("en-US", {
                      minimumFractionDigits: currentPrice < 1 ? 6 : 2,
                      maximumFractionDigits: currentPrice < 1 ? 6 : 2,
                    })}`
                  : "Connecting…"}
              </span>
            </div>

            <button
              onClick={pollStatus}
              className="p-2 hover:bg-zinc-800 rounded-lg transition-colors text-zinc-400 hover:text-zinc-200"
              title="Refresh status"
            >
              <RefreshCw size={15} />
            </button>
          </div>
        </div>
      </header>

      {/* Main layout */}
      <main className="max-w-[1600px] mx-auto px-6 py-6">
        <div className="grid grid-cols-1 xl:grid-cols-[380px_1fr] gap-6">
          {/* Left: Settings */}
          <div className="space-y-4">
            <SettingsPanel
              onStart={handleStart}
              onStop={handleStop}
              isRunning={isRunning}
              isLoading={isLoading}
              errorMessage={botState.errorMessage}
            />

            {/* Quick guide */}
            <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 text-xs text-zinc-500 space-y-2">
              <p className="font-semibold text-zinc-400 uppercase tracking-wide text-[11px]">How it works</p>
              <ul className="space-y-1.5">
                <li>① Places <span className="text-zinc-300">limit BUY</span> at the running price</li>
                <li>② Waits for it to fill — re-prices if the market moves away</li>
                <li>③ Places <span className="text-zinc-300">limit SELL</span> at entry + TP offset</li>
                <li>④ If price falls to <span className="text-zinc-300">entry − SL</span> → market sell (safety)</li>
                <li>⑤ Repeats cycles until volume target reached</li>
              </ul>
            </div>
          </div>

          {/* Right: Stats + Chart + Trades */}
          <div className="space-y-6">
            <StatsPanel
              status={botState.status}
              volumeCompleted={botState.volumeCompleted}
              volumeTarget={botState.volumeTarget}
              cycleCount={botState.cycleCount}
              totalPnl={botState.totalPnl}
              tradeCount={botState.tradeCount}
              currentPrice={currentPrice}
              pair={activePair}
              startTime={botState.startTime}
            />

            <PriceChart pair={activePair} height={320} />

            <TradeTable trades={botState.trades} />
          </div>
        </div>
      </main>
    </div>
  );
}
