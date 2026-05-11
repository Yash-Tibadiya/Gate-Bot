"use client";

import { useEffect, useRef } from "react";

interface PriceChartProps {
  pair: string;
  height?: number;
}

export default function PriceChart({ pair, height = 340 }: PriceChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<any>(null);
  const seriesRef = useRef<any>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const barBufferRef = useRef<Map<number, { open: number; high: number; low: number; close: number; volume: number }>>(new Map());

  useEffect(() => {
    if (!containerRef.current) return;

    let chart: any;
    let series: any;

    const initChart = async () => {
      const { createChart, ColorType, LineStyle, CandlestickSeries } = await import("lightweight-charts");

      chart = createChart(containerRef.current!, {
        layout: {
          background: { type: ColorType.Solid, color: "#0f0f0f" },
          textColor: "#71717a",
          fontFamily: "Inter, system-ui, sans-serif",
        },
        grid: {
          vertLines: { color: "#1f1f1f", style: LineStyle.Dashed },
          horzLines: { color: "#1f1f1f", style: LineStyle.Dashed },
        },
        crosshair: {
          vertLine: { color: "#3b82f6", labelBackgroundColor: "#3b82f6" },
          horzLine: { color: "#3b82f6", labelBackgroundColor: "#3b82f6" },
        },
        timeScale: {
          borderColor: "#27272a",
          timeVisible: true,
          secondsVisible: false,
        },
        rightPriceScale: { borderColor: "#27272a" },
        width: containerRef.current!.clientWidth,
        height,
      });

      series = chart.addSeries(CandlestickSeries, {
        upColor: "#10b981",
        downColor: "#ef4444",
        borderUpColor: "#10b981",
        borderDownColor: "#ef4444",
        wickUpColor: "#10b981",
        wickDownColor: "#ef4444",
      });

      chartRef.current = chart;
      seriesRef.current = series;

      // Load historical candles (last 100 1-minute candles via REST)
      const gatePair = pair.replace("/", "_");
      try {
        const res = await fetch(
          `https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=${gatePair}&interval=1m&limit=100`
        );
        const data = await res.json();
        const candles = data.map((c: string[]) => ({
          time: parseInt(c[0]) as any,
          open: parseFloat(c[5]),
          high: parseFloat(c[3]),
          low: parseFloat(c[4]),
          close: parseFloat(c[2]),
        }));
        if (candles.length) series.setData(candles);
      } catch {}

      // Connect WebSocket for live price
      const gatePairWs = pair.replace("/", "_");
      const ws = new WebSocket("wss://api.gateio.ws/ws/v4/");
      wsRef.current = ws;

      ws.onopen = () => {
        ws.send(JSON.stringify({
          time: Math.floor(Date.now() / 1000),
          channel: "spot.tickers",
          event: "subscribe",
          payload: [gatePairWs],
        }));
      };

      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data);
          if (msg.event === "update" && msg.result?.last) {
            const price = parseFloat(msg.result.last);
            const now = Math.floor(Date.now() / 1000);
            const minute = Math.floor(now / 60) * 60;

            if (!barBufferRef.current.has(minute)) {
              barBufferRef.current.set(minute, { open: price, high: price, low: price, close: price, volume: 0 });
            }
            const bar = barBufferRef.current.get(minute)!;
            bar.close = price;
            if (price > bar.high) bar.high = price;
            if (price < bar.low) bar.low = price;

            series.update({ time: minute as any, ...bar });
          }
        } catch {}
      };

      const handleResize = () => {
        if (containerRef.current && chart) {
          chart.applyOptions({ width: containerRef.current.clientWidth });
        }
      };
      window.addEventListener("resize", handleResize);

      return () => window.removeEventListener("resize", handleResize);
    };

    initChart();

    return () => {
      wsRef.current?.close();
      chartRef.current?.remove();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pair]);

  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
      <div className="px-5 py-3 border-b border-zinc-800 flex items-center justify-between">
        <span className="font-semibold text-zinc-200">{pair} — 1m Chart</span>
        <span className="text-xs text-zinc-500 bg-zinc-800 px-2 py-1 rounded-full">Live</span>
      </div>
      <div ref={containerRef} style={{ height }} />
    </div>
  );
}
