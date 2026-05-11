"use client";

import { ArrowDownCircle, ArrowUpCircle, CheckCircle, AlertCircle, Clock } from "lucide-react";
import { TradeRecord } from "@/lib/bot-engine";

interface TradeTableProps {
  trades: TradeRecord[];
}

function fmt(n: number, d = 2) {
  return n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
}

function fmtTime(ts: number) {
  return new Date(ts).toLocaleTimeString("en-US", { hour12: false });
}

const statusConfig: Record<string, { label: string; color: string; icon: React.ReactNode }> = {
  tp_hit: { label: "TP Hit", color: "text-emerald-400 bg-emerald-400/10", icon: <CheckCircle size={12} /> },
  sl_hit: { label: "SL Hit", color: "text-red-400 bg-red-400/10", icon: <AlertCircle size={12} /> },
  closed: { label: "Filled", color: "text-blue-400 bg-blue-400/10", icon: <CheckCircle size={12} /> },
  open: { label: "Open", color: "text-yellow-400 bg-yellow-400/10", icon: <Clock size={12} /> },
  pending: { label: "Pending", color: "text-zinc-400 bg-zinc-700", icon: <Clock size={12} /> },
  cancelled: { label: "Cancelled", color: "text-zinc-500 bg-zinc-800", icon: <AlertCircle size={12} /> },
};

export default function TradeTable({ trades }: TradeTableProps) {
  const reversed = [...trades].reverse();

  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
      <div className="px-5 py-4 border-b border-zinc-800 flex items-center justify-between">
        <h3 className="font-semibold text-zinc-200">Trade History</h3>
        <span className="text-xs text-zinc-500 bg-zinc-800 px-2 py-1 rounded-full">{trades.length} trades</span>
      </div>

      {trades.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 text-zinc-600">
          <Clock size={32} className="mb-3 opacity-50" />
          <p className="text-sm">No trades yet. Start the bot to begin.</p>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-zinc-800 text-xs text-zinc-500 uppercase tracking-wide">
                <th className="text-left px-5 py-3">Time</th>
                <th className="text-left px-4 py-3">Cycle</th>
                <th className="text-left px-4 py-3">Side</th>
                <th className="text-right px-4 py-3">Price</th>
                <th className="text-right px-4 py-3">Amount</th>
                <th className="text-right px-4 py-3">USD Value</th>
                <th className="text-right px-4 py-3">P&L</th>
                <th className="text-center px-4 py-3">Status</th>
              </tr>
            </thead>
            <tbody>
              {reversed.map((trade) => {
                const sc = statusConfig[trade.status] ?? statusConfig.pending;
                const isBuy = trade.side === "buy";
                return (
                  <tr
                    key={trade.id}
                    className="border-b border-zinc-800/50 hover:bg-zinc-800/40 transition-colors"
                  >
                    <td className="px-5 py-3 text-zinc-400 font-mono">{fmtTime(trade.timestamp)}</td>
                    <td className="px-4 py-3 text-zinc-500">#{trade.cycleId}</td>
                    <td className="px-4 py-3">
                      <span className={`flex items-center gap-1.5 font-semibold ${isBuy ? "text-emerald-400" : "text-red-400"}`}>
                        {isBuy
                          ? <ArrowDownCircle size={14} />
                          : <ArrowUpCircle size={14} />}
                        {trade.side.toUpperCase()}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-zinc-200">
                      ${fmt(trade.price, trade.price < 1 ? 6 : 2)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-zinc-300">
                      {fmt(trade.amount, 6)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-zinc-200">
                      ${fmt(trade.usdValue)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono">
                      {trade.pnl !== undefined ? (
                        <span className={trade.pnl >= 0 ? "text-emerald-400" : "text-red-400"}>
                          {trade.pnl >= 0 ? "+" : ""}${fmt(Math.abs(trade.pnl), 4)}
                        </span>
                      ) : (
                        <span className="text-zinc-600">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-center">
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium ${sc.color}`}>
                        {sc.icon}
                        {sc.label}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
