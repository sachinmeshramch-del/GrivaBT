import WebSocket from "ws";
import { setLatestPrice, buildLivePrice } from "./priceEvents.js";
import { logger } from "./logger.js";

// ── Types ─────────────────────────────────────────────────────────────────────
export interface KlineCandle {
  time:  number;
  open:  number;
  high:  number;
  low:   number;
  close: number;
}

export type KlineDataSource = "BINANCE_WS" | "BINANCE_REST" | "COINBASE_WS";

// ── Candle buffers ────────────────────────────────────────────────────────────
const MAX_CANDLES = 200;
const _candles: Record<string, KlineCandle[]> = { "1m": [], "5m": [] };
let _lastKlineUpdateMs = 0;
let _activeDataSource: KlineDataSource = "BINANCE_REST";

export function getKlineCandles(interval: string): KlineCandle[] {
  return _candles[interval] ?? [];
}

export function getKlineActiveDataSource(): KlineDataSource {
  return _activeDataSource;
}

export function getLastKlineUpdateMs(): number {
  return _lastKlineUpdateMs;
}

// ── Candle buffer helper ──────────────────────────────────────────────────────
function upsertCandle(interval: string, candle: KlineCandle) {
  const buf = _candles[interval];
  if (!buf) return;
  const last = buf[buf.length - 1];
  if (last && last.time === candle.time) {
    buf[buf.length - 1] = candle; // update forming candle in-place
  } else {
    buf.push(candle);
    if (buf.length > MAX_CANDLES) buf.shift();
  }
}

// ── PRIMARY: Binance combined kline WS (1m + 5m) ─────────────────────────────
// Combined stream avoids two separate connections
const KLINE_WS_URL =
  "wss://fstream.binance.com/stream?streams=btcusdt@kline_1m/btcusdt@kline_5m";

let klineWs: WebSocket | null = null;
let klineReconnectDelay = 5_000;
let klineReconnectTimer: ReturnType<typeof setTimeout> | null = null;

function handleKlineMessage(raw: string) {
  let msg: unknown;
  try { msg = JSON.parse(raw); } catch { return; }
  if (typeof msg !== "object" || msg === null) return;

  const ev   = msg as Record<string, unknown>;
  const data = ev["data"] as Record<string, unknown> | undefined;
  if (!data || data["e"] !== "kline") return;

  const k        = data["k"] as Record<string, unknown>;
  const interval = k["i"] as string; // "1m" or "5m"

  const candle: KlineCandle = {
    time:  Math.floor((k["t"] as number) / 1000),
    open:  parseFloat(k["o"] as string),
    high:  parseFloat(k["h"] as string),
    low:   parseFloat(k["l"] as string),
    close: parseFloat(k["c"] as string),
  };

  if (isNaN(candle.close) || candle.close <= 0) return;

  upsertCandle(interval, candle);
  _lastKlineUpdateMs = Date.now();
  _activeDataSource  = "BINANCE_WS";
}

function connectKlineWS() {
  logger.info("Connecting Binance kline WebSocket (1m + 5m combined stream)…");
  klineWs = new WebSocket(KLINE_WS_URL);

  klineWs.on("open", () => {
    logger.info("✅ Binance kline WS connected — streaming BTCUSDT 1m + 5m candles");
    klineReconnectDelay = 5_000;
    _activeDataSource   = "BINANCE_WS";
  });

  klineWs.on("message", (data: WebSocket.RawData) => {
    handleKlineMessage(data.toString());
  });

  klineWs.on("error", (err) => {
    logger.warn({ err: err.message }, "❌ Binance kline WS error — switching to REST backup");
    _activeDataSource = "BINANCE_REST";
  });

  klineWs.on("close", (code) => {
    logger.warn({ code }, "Binance kline WS disconnected — will reconnect");
    _activeDataSource = "BINANCE_REST";
    scheduleKlineReconnect();
  });
}

function scheduleKlineReconnect() {
  if (klineReconnectTimer) return;
  klineReconnectTimer = setTimeout(() => {
    klineReconnectTimer = null;
    klineReconnectDelay = Math.min(klineReconnectDelay * 2, 120_000);
    connectKlineWS();
  }, klineReconnectDelay);
}

// ── BACKUP 1: Binance REST candle polling ─────────────────────────────────────
async function fetchRestCandles(interval: "1m" | "5m"): Promise<boolean> {
  try {
    const res = await fetch(
      `https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=${interval}&limit=200`,
      { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(6_000) },
    );
    if (!res.ok) return false;
    const json = await res.json() as unknown[][];
    const candles: KlineCandle[] = json
      .map(row => ({
        time:  Math.floor((row[0] as number) / 1000),
        open:  parseFloat(row[1] as string),
        high:  parseFloat(row[2] as string),
        low:   parseFloat(row[3] as string),
        close: parseFloat(row[4] as string),
      }))
      .filter(c => c.close > 0);
    if (candles.length === 0) return false;
    _candles[interval] = candles;
    return true;
  } catch {
    return false;
  }
}

// ── BACKUP 2: Coinbase WebSocket — price ticks only ───────────────────────────
// Activates only when Binance kline WS AND REST both fail (3 consecutive failures)
const COINBASE_SPREAD = 1.00;
let coinbaseWs: WebSocket | null = null;
let coinbaseReconnectTimer: ReturnType<typeof setTimeout> | null = null;

function connectCoinbaseWS() {
  if (coinbaseWs && coinbaseWs.readyState === WebSocket.OPEN) return;
  logger.warn("🔄 Activating Coinbase WebSocket price backup (wss://ws-feed.exchange.coinbase.com)");

  coinbaseWs = new WebSocket("wss://ws-feed.exchange.coinbase.com");

  coinbaseWs.on("open", () => {
    logger.info("✅ Coinbase WebSocket connected — BTC-USD match stream active");
    _activeDataSource = "COINBASE_WS";
    coinbaseWs!.send(JSON.stringify({
      type:        "subscribe",
      product_ids: ["BTC-USD"],
      channels:    ["matches"],
    }));
  });

  coinbaseWs.on("message", (raw: WebSocket.RawData) => {
    let msg: unknown;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (typeof msg !== "object" || msg === null) return;
    const ev = msg as Record<string, unknown>;
    if (ev["type"] !== "match") return;

    const price = parseFloat(ev["price"] as string);
    if (isNaN(price) || price <= 0) return;

    const live = buildLivePrice(
      {
        price,
        change:        0,
        changePercent: 0,
        high24h:       price,
        low24h:        price,
        timestamp:     new Date().toISOString(),
      },
      COINBASE_SPREAD,
      "coinbase_ws",
    );
    setLatestPrice(live);
  });

  coinbaseWs.on("error", (err) => {
    logger.warn({ err: err.message }, "Coinbase WS error");
  });

  coinbaseWs.on("close", () => {
    logger.warn("Coinbase WS closed — retrying in 10s");
    coinbaseReconnectTimer = setTimeout(() => {
      coinbaseReconnectTimer = null;
      if (_activeDataSource === "COINBASE_WS") connectCoinbaseWS();
    }, 10_000);
  });
}

function disconnectCoinbaseWS() {
  if (coinbaseWs) {
    coinbaseWs.removeAllListeners();
    coinbaseWs.close();
    coinbaseWs = null;
  }
  if (coinbaseReconnectTimer) {
    clearTimeout(coinbaseReconnectTimer);
    coinbaseReconnectTimer = null;
  }
}

// ── WATCHDOG: monitors WS freshness, orchestrates fallbacks ──────────────────
const STALE_WS_MS  = 3_000; // consider WS stale after 3s silence
const WATCHDOG_MS  = 2_000; // check every 2s
let restFailures   = 0;
const MAX_FAILURES = 3;     // 3 consecutive REST failures → activate Coinbase

function startWatchdog() {
  setInterval(async () => {
    const wsAge   = Date.now() - _lastKlineUpdateMs;
    const wsAlive = _lastKlineUpdateMs > 0 && wsAge <= STALE_WS_MS;

    if (wsAlive) {
      // WS is healthy — reset failure counters, drop Coinbase if it was active
      if (restFailures > 0) restFailures = 0;
      if (_activeDataSource === "COINBASE_WS") {
        logger.info("Binance kline WS recovered — disconnecting Coinbase backup");
        _activeDataSource = "BINANCE_WS";
        disconnectCoinbaseWS();
      }
      return;
    }

    // WS is stale — poll Binance REST backup for candle data
    logger.warn(
      { wsAgeSec: Math.round(wsAge / 1000) },
      "⚠️ Binance kline WS silent — polling REST backup",
    );
    _activeDataSource = "BINANCE_REST";

    const [ok1m, ok5m] = await Promise.all([
      fetchRestCandles("1m"),
      fetchRestCandles("5m"),
    ]);

    if (ok1m && ok5m) {
      restFailures = 0;
      if (coinbaseWs?.readyState === WebSocket.OPEN) {
        logger.info("REST candle backup OK — disconnecting Coinbase");
        disconnectCoinbaseWS();
        _activeDataSource = "BINANCE_REST";
      }
    } else {
      restFailures++;
      logger.warn({ restFailures, maxFailures: MAX_FAILURES }, "REST candle backup failed");
      if (restFailures >= MAX_FAILURES) {
        logger.warn("⚠️ REST failed 3× — activating Coinbase WS price backup");
        connectCoinbaseWS();
      }
    }
  }, WATCHDOG_MS);
}

// ── Bootstrap ─────────────────────────────────────────────────────────────────
export async function startBinanceKlineStream(): Promise<void> {
  // Prime candle buffers via REST immediately so signal engine works from first call
  logger.info("Priming candle buffers from Binance REST…");
  const [ok1m, ok5m] = await Promise.all([
    fetchRestCandles("1m"),
    fetchRestCandles("5m"),
  ]);
  if (ok1m && ok5m) {
    logger.info(
      { "1m": _candles["1m"].length, "5m": _candles["5m"].length },
      "✅ Candle buffers primed — connecting kline WS",
    );
  } else {
    logger.warn("Failed to prime candle buffers — signal engine will fall back to REST on demand");
  }

  connectKlineWS(); // real-time WS updates from this point
  startWatchdog();  // watchdog runs every 2s, orchestrates fallbacks
}
