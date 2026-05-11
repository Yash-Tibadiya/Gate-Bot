"use client";

import { TrendingUp, TrendingDown, Activity, Target, Zap, DollarSign } from "lucide-react";

interface StatsPanelProps {
  status: string;
  volumeCompleted: number;
  volumeTarget: number;
  cycleCount: number;
  totalPnl: number;
  tradeCount: number;
  currentPrice: number;
  pair: string;
  startTime?: number;
}

function fmt(n: number, decimals = 2) {
  return n.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function elapsed(startTime?: number) {
  if (!startTime) return "—";
  const sec = Math.floor((Date.now() - startTime) / 1000);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return `${h}h ${m}m ${s}s`;
}

export default function StatsPanel({
  status,
  volumeCompleted,
  volumeTarget,
  cycleCount,
  totalPnl,
  tradeCount,
  currentPrice,
  pair,
  startTime,
}: StatsPanelProps) {
  const progress = volumeTarget > 0 ? Math.min((volumeCompleted / volumeTarget) * 100, 100) : 0;

  const statusColor =
    status === "running" ? "text-emerald-400" :
    status === "completed" ? "text-blue-400" :
    status === "error" ? "text-red-400" :
    "text-zinc-400";

  const statusDot =
    status === "running" ? "bg-emerald-400 animate-pulse" :
    status === "completed" ? "bg-blue-400" :
    status === "error" ? "bg-red-400" :
    "bg-zinc-500";

  const pnlColor = totalPnl >= 0 ? "text-emerald-400" : "text-red-400";

  return (
    <div className="space-y-4">
      {/* Status bar */}
      <div className="flex items-center justify-between bg-zinc-900 border border-zinc-800 rounded-xl p-4">
        <div className="flex items-center gap-3">
          <div className={`w-2.5 h-2.5 rounded-full ${statusDot}`} />
          <span className="text-zinc-400 text-sm">Bot Status</span>
          <span className={`font-semibold capitalize ${statusColor}`}>{status}</span>
        </div>
        <div className="flex items-center gap-2 text-sm text-zinc-400">
          <Activity size={14} />
          <span>Elapsed: <span className="text-zinc-200">{elapsed(startTime)}</span></span>
        </div>
      </div>

      {/* Volume progress */}
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-zinc-400">
            <Target size={16} />
            <span className="text-sm font-medium">Volume Progress</span>
          </div>
          <span className="text-sm font-bold text-white">{fmt(progress, 1)}%</span>
        </div>
        <div className="h-3 bg-zinc-800 rounded-full overflow-hidden">
          <div
            className="h-full rounded-full transition-all duration-500"
            style={{
              width: `${progress}%`,
              background: "linear-gradient(90deg, #10b981, #3b82f6)",
            }}
          />
        </div>
        <div className="flex justify-between text-sm">
          <span className="text-zinc-400">Completed: <span className="text-emerald-400 font-semibold">${fmt(volumeCompleted)}</span></span>
          <span className="text-zinc-400">Target: <span className="text-white font-semibold">${fmt(volumeTarget)}</span></span>
        </div>
      </div>

      {/* Stats grid */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatCard
          icon={<DollarSign size={18} className="text-blue-400" />}
          label="Current Price"
          value={currentPrice > 0 ? `$${fmt(currentPrice, currentPrice < 1 ? 6 : 2)}` : "—"}
          sub={pair}
        />
        <StatCard
          icon={<Zap size={18} className="text-yellow-400" />}
          label="Cycles Done"
          value={String(cycleCount)}
          sub={`${tradeCount} trades`}
        />
        <StatCard
          icon={totalPnl >= 0 ? <TrendingUp size={18} className="text-emerald-400" /> : <TrendingDown size={18} className="text-red-400" />}
          label="Total P&L"
          value={`${totalPnl >= 0 ? "+" : ""}$${fmt(Math.abs(totalPnl))}`}
          valueClass={pnlColor}
          sub="realized"
        />
        <StatCard
          icon={<Activity size={18} className="text-purple-400" />}
          label="Remaining"
          value={`$${fmt(Math.max(0, volumeTarget - volumeCompleted))}`}
          sub="to target"
        />
      </div>
    </div>
  );
}

function StatCard({
  icon,
  label,
  value,
  sub,
  valueClass = "text-white",
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  sub?: string;
  valueClass?: string;
}) {
  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 flex flex-col gap-2">
      <div className="flex items-center gap-2">
        {icon}
        <span className="text-xs text-zinc-500 font-medium">{label}</span>
      </div>
      <div className={`text-lg font-bold ${valueClass}`}>{value}</div>
      {sub && <div className="text-xs text-zinc-500">{sub}</div>}
    </div>
  );
}
