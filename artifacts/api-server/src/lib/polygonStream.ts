import { setLatestPrice, buildLivePrice, type LivePrice } from "./priceEvents.js";
import { fetchGoldPrice } from "./goldPrice.js";
import { logger } from "./logger.js";
import { getLastTwelveDataTickMs } from "./twelveDataStream.js";

// Binance REST fallback — only dispatches ticks when Binance WS has been silent for 3s
const BINANCE_STALE_MS = 3_000;
const SPREAD = 1.00; // BTC typical spread

let fallbackTimer: ReturnType<typeof setInterval> | null = null;

// ── Binance REST gap-filler polling ──────────────────────────────────────────
// Always runs at 2s intervals; skips if Binance WS sent a tick recently
function startFallbackPolling() {
  if (fallbackTimer) return;
  logger.info("Starting Binance REST gap-filler polling (2s)");
  fallbackTimer = setInterval(async () => {
    // Skip if Binance WebSocket is active (primary source)
    if (Date.now() - getLastTwelveDataTickMs() <= BINANCE_STALE_MS) return;
    try {
      const raw = await fetchGoldPrice();
      const live = buildLivePrice(raw, SPREAD, "binance_rest");
      setLatestPrice(live);
    } catch {
      // ignore
    }
  }, 2000);
}

export function startPolygonStream() {
  startFallbackPolling();
}
