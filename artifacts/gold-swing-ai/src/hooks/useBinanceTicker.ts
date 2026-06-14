import { useState, useEffect, useCallback } from "react";

export interface BinanceFuturesTicker {
  markPrice: number;
  lastPrice: number;
  priceChangePercent: number;
  highPrice: number;
  lowPrice: number;
  volumeBTC: number;
  volumeUSDT: number;
}

function fmt(v: number): string {
  if (v >= 1_000_000_000) return (v / 1_000_000_000).toFixed(2) + "B";
  if (v >= 1_000_000)     return (v / 1_000_000).toFixed(2) + "M";
  if (v >= 1_000)         return (v / 1_000).toFixed(2) + "K";
  return v.toFixed(2);
}
export { fmt as formatVolume };

export function useBinanceTicker() {
  const [data, setData] = useState<BinanceFuturesTicker | null>(null);

  const fetch24h = useCallback(async () => {
    try {
      const [tickerRes, markRes] = await Promise.all([
        fetch("https://fapi.binance.com/fapi/v1/ticker/24hr?symbol=BTCUSDT"),
        fetch("https://fapi.binance.com/fapi/v1/premiumIndex?symbol=BTCUSDT"),
      ]);
      const t = await tickerRes.json();
      const m = await markRes.json();
      setData({
        markPrice:          parseFloat(m.markPrice),
        lastPrice:          parseFloat(t.lastPrice),
        priceChangePercent: parseFloat(t.priceChangePercent),
        highPrice:          parseFloat(t.highPrice),
        lowPrice:           parseFloat(t.lowPrice),
        volumeBTC:          parseFloat(t.volume),
        volumeUSDT:         parseFloat(t.quoteVolume),
      });
    } catch {
      // silently ignore
    }
  }, []);

  useEffect(() => {
    fetch24h();
    const id = setInterval(fetch24h, 5000);
    return () => clearInterval(id);
  }, [fetch24h]);

  return data;
}
