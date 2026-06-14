import WebSocket from "ws";
import { setLatestPrice, type LivePrice } from "./priceEvents.js";
import { getKlineActiveDataSource } from "./binanceKlineStream.js";
import { logger } from "./logger.js";

const SPREAD = 1.00; // BTC typical tight spread
const BINANCE_WS_BASE = "wss://fstream.binance.com/ws";
const BTC_TICKER_STREAM = "btcusdt@ticker";

const RECONNECT_DELAY_BASE = 5_000;
const RECONNECT_DELAY_MAX  = 120_000;

let ws: WebSocket | null = null;
let reconnectDelay = RECONNECT_DELAY_BASE;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

// Exported so fallback poller can check staleness
let _lastTick = 0;
export function getLastTwelveDataTickMs(): number { return _lastTick; }

function handleMessage(raw: string) {
  let msg: unknown;
  try { msg = JSON.parse(raw); } catch { return; }
  if (typeof msg !== "object" || msg === null) return;

  const ev = msg as Record<string, unknown>;
  const eventType = ev["e"] as string | undefined;

  // Only handle 24hrTicker events
  if (eventType !== "24hrTicker") return;

  const lastPrice     = typeof ev["c"] === "string" ? parseFloat(ev["c"]) : NaN;
  const bidPrice      = typeof ev["b"] === "string" ? parseFloat(ev["b"]) : NaN;
  const askPrice      = typeof ev["a"] === "string" ? parseFloat(ev["a"]) : NaN;
  const priceChange   = typeof ev["p"] === "string" ? parseFloat(ev["p"]) : 0;
  const changePct     = typeof ev["P"] === "string" ? parseFloat(ev["P"]) : 0;
  const high24h       = typeof ev["h"] === "string" ? parseFloat(ev["h"]) : lastPrice;
  const low24h        = typeof ev["l"] === "string" ? parseFloat(ev["l"]) : lastPrice;
  const eventTime     = typeof ev["E"] === "number"  ? ev["E"] : Date.now();

  if (!lastPrice || isNaN(lastPrice)) return;

  // Use real bid/ask from Binance if available, otherwise compute from spread
  const bid = !isNaN(bidPrice) ? +bidPrice.toFixed(2) : +(lastPrice - SPREAD / 2).toFixed(2);
  const ask = !isNaN(askPrice) ? +askPrice.toFixed(2) : +(lastPrice + SPREAD / 2).toFixed(2);
  const actualSpread = +(ask - bid).toFixed(2);

  logger.info(
    { "[Binance] Price": +lastPrice.toFixed(2), bid, ask, spread: actualSpread },
    "[Binance] Ticker received"
  );

  // Source tag reflects overall data-source health so the UI shows degraded state
  const klineDs = getKlineActiveDataSource();
  const tickSource: LivePrice["source"] =
    klineDs === "BINANCE_REST" ? "binance_rest" :
    klineDs === "COINBASE_WS"  ? "coinbase_ws"  :
    "binance_ws";

  const live: LivePrice = {
    price:         +lastPrice.toFixed(2),
    bid,
    ask,
    spread:        actualSpread,
    change:        +priceChange.toFixed(2),
    changePercent: +changePct.toFixed(3),
    high24h:       +high24h.toFixed(2),
    low24h:        +low24h.toFixed(2),
    timestamp:     new Date(eventTime as number).toISOString(),
    direction:     "unchanged",
    ms:            eventTime as number,
    source:        tickSource,
  };

  _lastTick = Date.now();
  setLatestPrice(live);
}

function connect() {
  const url = `${BINANCE_WS_BASE}/${BTC_TICKER_STREAM}`;
  logger.info("Connecting to Binance WebSocket for real-time BTCUSDT ticks…");

  ws = new WebSocket(url);

  ws.on("open", () => {
    logger.info("Binance WebSocket connected — streaming BTCUSDT ticker");
    reconnectDelay = RECONNECT_DELAY_BASE;
  });

  ws.on("message", (data: WebSocket.RawData) => {
    handleMessage(data.toString());
  });

  ws.on("error", (err) => {
    logger.warn({ err: err.message }, "Binance WebSocket error");
  });

  ws.on("close", (code, reason) => {
    logger.warn({ code, reason: reason.toString() }, "Binance WebSocket disconnected — will reconnect");
    scheduleReconnect();
  });
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
    reconnectDelay = Math.min(reconnectDelay * 2, RECONNECT_DELAY_MAX);
  }, reconnectDelay);
}

export function startTwelveDataStream() {
  connect();
}
