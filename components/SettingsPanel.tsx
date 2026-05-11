"use client";

import { useState } from "react";
import { Settings, Play, Square, AlertTriangle, Info, KeyRound } from "lucide-react";
import { BotConfig } from "@/lib/bot-engine";

interface SettingsPanelProps {
  onStart: (config: BotConfig) => void;
  onStop: () => void;
  isRunning: boolean;
  isLoading: boolean;
  errorMessage?: string;
}

const POPULAR_PAIRS = [
  "BTC/USDT", "ETH/USDT", "SOL/USDT", "BNB/USDT", "XRP/USDT",
  "DOGE/USDT", "ADA/USDT", "AVAX/USDT", "MATIC/USDT", "LINK/USDT",
];

function InputField({
  label,
  value,
  onChange,
  type = "text",
  placeholder,
  hint,
  disabled,
  min,
  step,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  placeholder?: string;
  hint?: string;
  disabled?: boolean;
  min?: string;
  step?: string;
}) {
  return (
    <div className="space-y-1.5">
      <label className="text-xs font-medium text-zinc-400 uppercase tracking-wide">{label}</label>
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        disabled={disabled}
        min={min}
        step={step}
        className="w-full bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2.5 text-sm text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/30 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
      />
      {hint && <p className="text-xs text-zinc-600">{hint}</p>}
    </div>
  );
}

export default function SettingsPanel({
  onStart,
  onStop,
  isRunning,
  isLoading,
  errorMessage,
}: SettingsPanelProps) {
  const [pair, setPair] = useState("BTC/USDT");
  const [customPair, setCustomPair] = useState("");
  const [orderSize, setOrderSize] = useState("200");
  const [volumeTarget, setVolumeTarget] = useState("10000");
  const [takeProfit, setTakeProfit] = useState("0.1");
  const [stopLoss, setStopLoss] = useState("0.5");

  const activePair = customPair.trim() || pair;

  const handleStart = () => {
    const config: BotConfig = {
      apiKey: "",
      apiSecret: "",
      pair: activePair.toUpperCase().replace("-", "/"),
      orderSizeUSD: parseFloat(orderSize) || 200,
      volumeTarget: parseFloat(volumeTarget) || 10000,
      takeProfit: parseFloat(takeProfit) || 0.1,
      stopLoss: parseFloat(stopLoss) || 0.5,
    };

    onStart(config);
  };

  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
      <div className="px-5 py-4 border-b border-zinc-800 flex items-center gap-2">
        <Settings size={16} className="text-zinc-400" />
        <h3 className="font-semibold text-zinc-200">Bot Configuration</h3>
      </div>

      <div className="p-5 space-y-5">
        {/* API Credentials Status */}
        <div className="p-3 bg-zinc-800/60 border border-zinc-700 rounded-lg flex items-start gap-2.5">
          <KeyRound size={14} className="mt-0.5 shrink-0 text-emerald-400" />
          <div className="text-xs text-zinc-400 leading-relaxed">
            API credentials are loaded from <code className="px-1 py-0.5 bg-zinc-900 rounded text-emerald-300 font-mono">.env.local</code>. Set <code className="text-zinc-200">GATE_API_KEY</code> and <code className="text-zinc-200">GATE_API_SECRET</code>, then restart the dev server.
          </div>
        </div>

        {/* Trading Pair */}
        <div className="space-y-3">
          <div className="text-xs font-semibold text-zinc-500 uppercase tracking-wider pb-1 border-b border-zinc-800">
            Trading Pair
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-400 uppercase tracking-wide">Select Pair</label>
            <select
              value={pair}
              onChange={(e) => { setPair(e.target.value); setCustomPair(""); }}
              disabled={isRunning}
              className="w-full bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2.5 text-sm text-zinc-100 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/30 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {POPULAR_PAIRS.map((p) => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
          </div>
          <InputField
            label="Custom Pair (override)"
            value={customPair}
            onChange={setCustomPair}
            placeholder="e.g. PEPE/USDT"
            disabled={isRunning}
            hint="Leave blank to use selection above"
          />
        </div>

        {/* Volume Settings */}
        <div className="space-y-3">
          <div className="text-xs font-semibold text-zinc-500 uppercase tracking-wider pb-1 border-b border-zinc-800">
            Volume Settings
          </div>
          <InputField
            label="Order Size (USD)"
            value={orderSize}
            onChange={setOrderSize}
            type="number"
            placeholder="200"
            min="1"
            step="1"
            disabled={isRunning}
            hint="USD value per buy order"
          />
          <InputField
            label="Volume Target (USD)"
            value={volumeTarget}
            onChange={setVolumeTarget}
            type="number"
            placeholder="10000"
            min="1"
            step="100"
            disabled={isRunning}
            hint="Total volume to generate (buy + sell combined)"
          />
        </div>

        {/* TP / SL */}
        <div className="space-y-3">
          <div className="text-xs font-semibold text-zinc-500 uppercase tracking-wider pb-1 border-b border-zinc-800">
            Take Profit & Stop Loss
          </div>
          <div className="p-3 bg-blue-500/10 border border-blue-500/20 rounded-lg flex gap-2 text-xs text-blue-300">
            <Info size={13} className="mt-0.5 shrink-0" />
            <span>Values are <strong>absolute price offsets</strong>. For a coin at $0.005, use TP=0.000001. For BTC, TP=0.1 means sell $0.1 above entry.</span>
          </div>
          <InputField
            label="Take Profit (price offset)"
            value={takeProfit}
            onChange={setTakeProfit}
            type="number"
            placeholder="0.1"
            min="0"
            step="0.0001"
            disabled={isRunning}
            hint={`Buy at X → limit sell at X + ${takeProfit}`}
          />
          <InputField
            label="Stop Loss (price offset)"
            value={stopLoss}
            onChange={setStopLoss}
            type="number"
            placeholder="0.5"
            min="0"
            step="0.0001"
            disabled={isRunning}
            hint={`Buy at X → market sell if price drops to X - ${stopLoss}`}
          />
        </div>

        {/* Fee warning */}
        <div className="p-3 bg-yellow-500/10 border border-yellow-500/20 rounded-lg flex gap-2 text-xs text-yellow-300">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" />
          <span>Gate.io charges ~0.2% fees per trade. Your TP must exceed 0.2% of the entry price to be profitable. Current TP: <strong>${takeProfit}</strong></span>
        </div>

        {/* Error */}
        {errorMessage && (
          <div className="p-3 bg-red-500/10 border border-red-500/20 rounded-lg flex gap-2 text-xs text-red-300">
            <AlertTriangle size={13} className="mt-0.5 shrink-0" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* Action buttons */}
        <div className="flex gap-3 pt-1">
          {!isRunning ? (
            <button
              onClick={handleStart}
              disabled={isLoading}
              className="flex-1 flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold py-3 rounded-xl transition-colors text-sm"
            >
              <Play size={16} />
              {isLoading ? "Starting…" : "Start Bot"}
            </button>
          ) : (
            <button
              onClick={onStop}
              disabled={isLoading}
              className="flex-1 flex items-center justify-center gap-2 bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white font-semibold py-3 rounded-xl transition-colors text-sm"
            >
              <Square size={16} />
              Stop Bot
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
