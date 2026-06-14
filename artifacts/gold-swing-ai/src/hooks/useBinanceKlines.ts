import { useState, useEffect, useCallback } from "react";

export type BinanceInterval = "15m" | "1h" | "4h" | "1d";

export interface StochRSIPoint { time: number; k: number; d: number }
export interface VolumePoint    { time: number; volume: number; quoteVol: number; ma5: number | null; ma10: number | null; isUp: boolean }
export interface PerformanceStat { label: string; value: number | null }

// ── Math helpers ──────────────────────────────────────────────────────────────
function rsiSeries(closes: number[], period = 14): number[] {
  if (closes.length <= period) return [];
  let avgGain = 0, avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) avgGain += d; else avgLoss -= d;
  }
  avgGain /= period; avgLoss /= period;
  const out: number[] = new Array(period).fill(NaN);
  out.push(avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss));
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + Math.max(0, d))  / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(0, -d)) / period;
    out.push(avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss));
  }
  return out;
}

function smaOf(arr: number[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(period - 1).fill(null);
  for (let i = period - 1; i < arr.length; i++) {
    let s = 0;
    for (let j = i - period + 1; j <= i; j++) s += arr[j];
    out.push(s / period);
  }
  return out;
}

function calcStochRSI(closes: number[], rsiP = 14, stochP = 14, kP = 3, dP = 3) {
  const rsi = rsiSeries(closes, rsiP).filter(v => !isNaN(v));
  if (rsi.length < stochP) return { k: [] as (number | null)[], d: [] as (number | null)[] };
  const stoch: number[] = [];
  for (let i = stochP - 1; i < rsi.length; i++) {
    const slice = rsi.slice(i - stochP + 1, i + 1);
    const lo = Math.min(...slice), hi = Math.max(...slice);
    stoch.push(hi === lo ? 50 : ((rsi[i] - lo) / (hi - lo)) * 100);
  }
  const k = smaOf(stoch, kP);
  const kValid = k.filter((v): v is number => v !== null);
  const d = smaOf(kValid, dP);
  return { k, d };
}

// ── Main hook ──────────────────────────────────────────────────────────────────
export function useBinanceKlines(interval: BinanceInterval) {
  const [stochRSI,   setStochRSI]   = useState<StochRSIPoint[]>([]);
  const [volumeData, setVolumeData] = useState<VolumePoint[]>([]);
  const [perfStats,  setPerfStats]  = useState<PerformanceStat[]>([]);
  const [loading,    setLoading]    = useState(true);

  const fetchKlines = useCallback(async (ivl: BinanceInterval, limit: number) => {
    const res = await fetch(
      `https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=${ivl}&limit=${limit}`
    );
    return (await res.json()) as [number, string, string, string, string, string, number, string][];
  }, []);

  const load = useCallback(async () => {
    try {
      const [raw, raw1d] = await Promise.all([
        fetchKlines(interval, interval === "1d" ? 420 : 200),
        interval !== "1d" ? fetchKlines("1d", 420) : null,
      ]);

      // ── StochRSI + Volume from selected interval ──────────────────────────
      const closes  = raw.map(r => parseFloat(r[4]));
      const opens   = raw.map(r => parseFloat(r[1]));
      const volumes = raw.map(r => parseFloat(r[5]));
      const qvols   = raw.map(r => parseFloat(r[7]));
      const times   = raw.map(r => r[0]);

      const { k, d } = calcStochRSI(closes);
      const kOffset = closes.length - k.length;
      const dOffset = closes.length - d.length;
      const srsi: StochRSIPoint[] = [];
      for (let i = Math.max(kOffset, dOffset); i < closes.length; i++) {
        const ki = k[i - kOffset], di = d[i - dOffset];
        if (ki !== null && di !== null) {
          srsi.push({ time: times[i], k: +ki.toFixed(1), d: +di.toFixed(1) });
        }
      }
      setStochRSI(srsi.slice(-60));

      const ma5  = smaOf(volumes, 5);
      const ma10 = smaOf(volumes, 10);
      const vd: VolumePoint[] = raw.map((_, i) => ({
        time:     times[i],
        volume:   volumes[i],
        quoteVol: qvols[i],
        ma5:      ma5[i] !== undefined ? (ma5[i] as number | null) : null,
        ma10:     ma10[i] !== undefined ? (ma10[i] as number | null) : null,
        isUp:     closes[i] >= opens[i],
      }));
      setVolumeData(vd.slice(-60));

      // ── Performance from 1D data ──────────────────────────────────────────
      const d1raw    = raw1d ?? raw;
      const d1closes = d1raw.map(r => parseFloat(r[4]));
      const last     = d1closes[d1closes.length - 1];
      const perf = (n: number): number | null =>
        d1closes.length > n
          ? +((last - d1closes[d1closes.length - 1 - n]) / d1closes[d1closes.length - 1 - n] * 100).toFixed(2)
          : null;
      setPerfStats([
        { label: "Today",    value: perf(1)   },
        { label: "7 Days",   value: perf(7)   },
        { label: "30 Days",  value: perf(30)  },
        { label: "90 Days",  value: perf(90)  },
        { label: "180 Days", value: perf(180) },
        { label: "1 Year",   value: perf(365) },
      ]);

      setLoading(false);
    } catch {
      setLoading(false);
    }
  }, [interval, fetchKlines]);

  useEffect(() => {
    setLoading(true);
    load();
    const id = setInterval(load, 30000);
    return () => clearInterval(id);
  }, [load]);

  return { stochRSI, volumeData, perfStats, loading };
}
