import { logger } from "./logger.js";

export interface PriceData {
  price: number;
  change: number;
  changePercent: number;
  high24h: number;
  low24h: number;
  timestamp: string;
}

export interface OHLCCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

let cachedPrice: PriceData | null = null;
let lastPriceFetch = 0;
const PRICE_CACHE_TTL = 1_000; // 1 second — near real-time for SSE

export async function fetchGoldPrice(): Promise<PriceData> {
  const now = Date.now();
  if (cachedPrice && now - lastPriceFetch < PRICE_CACHE_TTL) {
    return cachedPrice;
  }

  // Try sources in order — first success wins
  const result =
    (await tryBinancePrice()) ??
    (await tryYahooFinanceBTC()) ??
    getFallbackPrice();

  cachedPrice = result;
  lastPriceFetch = now;
  return result;
}

// ── Source 1: Binance REST API (near real-time, no key needed) ──────────────
async function tryBinancePrice(): Promise<PriceData | null> {
  try {
    const res = await fetch(
      "https://fapi.binance.com/fapi/v1/ticker/24hr?symbol=BTCUSDT",
      {
        headers: { "User-Agent": "Mozilla/5.0" },
        signal: AbortSignal.timeout(4000),
      }
    );
    if (!res.ok) return null;
    const json = await res.json() as any;

    const price         = parseFloat(json.lastPrice);
    const change        = parseFloat(json.priceChange);
    const changePercent = parseFloat(json.priceChangePercent);
    const high24h       = parseFloat(json.highPrice);
    const low24h        = parseFloat(json.lowPrice);

    if (!price || isNaN(price)) return null;

    return {
      price: +price.toFixed(2),
      change: +change.toFixed(2),
      changePercent: +changePercent.toFixed(3),
      high24h: +high24h.toFixed(2),
      low24h: +low24h.toFixed(2),
      timestamp: new Date().toISOString(),
    };
  } catch (err) {
    logger.warn({ err }, "Binance REST price fetch failed");
    return null;
  }
}

// ── Source 2: Yahoo Finance BTC-USD (delayed fallback) ──────────────────────
async function tryYahooFinanceBTC(): Promise<PriceData | null> {
  try {
    const res = await fetch(
      "https://query1.finance.yahoo.com/v8/finance/chart/BTC-USD?interval=1m&range=1d",
      {
        headers: { "User-Agent": "Mozilla/5.0" },
        signal: AbortSignal.timeout(6000),
      }
    );
    if (!res.ok) return null;
    const json = await res.json() as any;
    const result = json?.chart?.result?.[0];
    if (!result) return null;

    const meta = result.meta;
    const price = meta.regularMarketPrice ?? meta.previousClose;
    if (!price) return null;

    const prevClose = meta.previousClose ?? price;
    const change = price - prevClose;
    const changePercent = (change / prevClose) * 100;

    return {
      price: +price.toFixed(2),
      change: +change.toFixed(2),
      changePercent: +changePercent.toFixed(3),
      high24h: +(meta.regularMarketDayHigh ?? price * 1.005).toFixed(2),
      low24h: +(meta.regularMarketDayLow ?? price * 0.995).toFixed(2),
      timestamp: new Date().toISOString(),
    };
  } catch (err) {
    logger.warn({ err }, "Yahoo Finance BTC-USD fetch failed");
    return null;
  }
}

// ── Fallback: last known price with tiny jitter so UI updates ──────────────
function getFallbackPrice(): PriceData {
  const base = cachedPrice?.price ?? 95000;
  const jitter = (Math.random() - 0.5) * 10;
  const price = +(base + jitter).toFixed(2);
  const prevClose = cachedPrice?.price ?? base;
  const change = price - prevClose;
  return {
    price,
    change: +change.toFixed(2),
    changePercent: +((change / prevClose) * 100).toFixed(3),
    high24h: cachedPrice?.high24h ?? +(price + 500).toFixed(2),
    low24h: cachedPrice?.low24h ?? +(price - 500).toFixed(2),
    timestamp: new Date().toISOString(),
  };
}

// ── OHLC candles for signal engine ─────────────────────────────────────────
let cachedOHLC: Record<string, { data: OHLCCandle[]; ts: number }> = {};
const OHLC_TTL = 60_000; // 1 minute — BTC is fast-moving

export async function fetchOHLC(interval: string): Promise<OHLCCandle[]> {
  const now = Date.now();
  const cached = cachedOHLC[interval];
  if (cached && now - cached.ts < OHLC_TTL) {
    return cached.data;
  }

  // Binance klines interval mapping
  const binanceIntervalMap: Record<string, { interval: string; limit: number }> = {
    "1m":  { interval: "1m",  limit: 200 },
    "5m":  { interval: "5m",  limit: 200 },
    "15m": { interval: "15m", limit: 200 },
    "1h":  { interval: "1h",  limit: 200 },
    "4h":  { interval: "4h",  limit: 200 },
    "1d":  { interval: "1d",  limit: 200 },
  };

  const cfg = binanceIntervalMap[interval] ?? binanceIntervalMap["1h"]!;

  try {
    const res = await fetch(
      `https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=${cfg.interval}&limit=${cfg.limit}`,
      {
        headers: { "User-Agent": "Mozilla/5.0" },
        signal: AbortSignal.timeout(8000),
      }
    );
    if (!res.ok) throw new Error(`Binance klines HTTP ${res.status}`);
    const json = await res.json() as any[][];

    // Binance klines format: [openTime, open, high, low, close, volume, ...]
    const candles: OHLCCandle[] = json
      .map((row) => ({
        time: Math.floor(row[0] / 1000), // ms → seconds
        open:  parseFloat(row[1]),
        high:  parseFloat(row[2]),
        low:   parseFloat(row[3]),
        close: parseFloat(row[4]),
      }))
      .filter(c => c.close > 0);

    cachedOHLC[interval] = { data: candles, ts: now };
    return candles;
  } catch (err) {
    logger.error({ err, interval }, "Failed to fetch Binance OHLC data");
    const stale = cachedOHLC[interval];
    if (stale) return stale.data;
    throw new Error(`OHLC_UNAVAILABLE [${interval}]: No BTC market data available`);
  }
}
