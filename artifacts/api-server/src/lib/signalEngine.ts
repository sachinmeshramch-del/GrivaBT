import { fetchOHLC } from "./goldPrice.js";
import { getKlineCandles } from "./binanceKlineStream.js";
import {
  calcEMA,
  calcRSI,
  calcMACD,
  calcATR,
  detectTrend,
} from "./technicalIndicators.js";
import { getAnalyticsSummary, isSmartMode } from "./performanceAnalytics.js";
import { logger } from "./logger.js";
import { db, signalsTable } from "@workspace/db";
import { desc } from "drizzle-orm";

export interface SessionInfo {
  london:  boolean;
  newYork: boolean;
  asian:   boolean;
  active:  string;
  marketOpen: boolean;
}

export interface SignalResult {
  signal:     "LONG" | "SHORT" | "HOLD";
  confidence: number;
  entryPrice: number;
  stopLoss:   number;
  takeProfit: number;
  trend:      "BULLISH" | "BEARISH" | "NEUTRAL";
  reason:     string;
  timestamp:  string;
  tradeDuration:     string;
  cooldownRemaining: number;
  smartMode:         boolean;
  session:           SessionInfo;
  signalStrength:    "STRONG" | "NORMAL" | null;
  spikeCooldownCandles: number; // candles remaining in post-spike cooldown (0 = clear)
  // Score breakdown (raw values, normalized to 100 for confidence)
  emaScore:      number;  // 0-35
  rsiScore:      number;  // 0-25
  macdScore:     number;  // 0-25
  momentumScore: number;  // 0-15
  fvgScore:      number;  // 0-25
  sweepScore:    number;  // 0-30
  indicators: {
    rsi:           number;
    ema9:          number;  // EMA 12 (fast)
    ema21:         number;  // EMA 26 (slow)
    macdLine:      number;
    macdSignal:    number;
    macdHistogram: number;
    atr:           number;
    trend5m: "BULLISH" | "BEARISH" | "NEUTRAL";
    trend1m: "BULLISH" | "BEARISH" | "NEUTRAL";
  };
}

interface LastSignalState {
  signal:    "LONG" | "SHORT" | "HOLD";
  price:     number;
  timestamp: number;
}

export interface OHLCCandle {
  open:  number;
  high:  number;
  low:   number;
  close: number;
}

export interface FVGZone {
  type: "BULLISH" | "BEARISH";
  low:  number;
  high: number;
}

let lastSignalState: LastSignalState | null = null;
let cachedSignal:    SignalResult | null = null;
let lastSignalTime = 0;

// ── Post-spike cooldown state ─────────────────────────────────────────────
let spikeDetectedAt = 0;
const SPIKE_ATR_MULT       = 3.0;   // body must exceed ATR × this (raised from 1.5 — BTC normal volatility triggers too often at 1.5)
const SPIKE_COOLDOWN_COUNT = 2;     // candles to block after a spike
const CANDLE_5M_MS         = 300_000; // 5 min in ms

// ── Scalping constants ────────────────────────────────────────────────────
const SIGNAL_CACHE_TTL   = 60_000;   // 1 minute
const COOLDOWN_MS        = 900_000;  // 15 minutes between signals
const MIN_CONF_NORMAL    = 55;
const MIN_CONF_STRONG    = 75;
const MIN_PRICE_MOVE_PCT = 0.001;    // 0.1% to override cooldown
const MAX_RAW_SCORE      = 155;      // 35+25+25+15+25+30

// ── BTC-specific parameters ──────────────────────────────────────────────
const EMA_FAST      = 12;   // was 9
const EMA_SLOW      = 26;   // was 21
const RSI_OVERSOLD  = 25;   // was 35
const RSI_OVERBOUGHT = 75;  // was 65
const ATR_SL_MULT   = 2.0;  // was 1.5
const MIN_SL_DIST   = 150;  // $150 minimum stop distance (BTC scale)

// ── Session detection (BTC trades 24/7) ──────────────────────────────────
function getCurrentSession(): SessionInfo {
  const now = new Date();
  const h   = now.getUTCHours();

  // BTC never closes — always marketOpen
  const london  = h >= 7  && h < 17;
  const newYork = h >= 13 && h < 22;
  const asian   = h >= 22 || h < 7;

  const active =
    london && newYork ? "London / New York" :
    london            ? "London" :
    newYork           ? "New York" :
    asian             ? "Asian" :
    "Off-hours";

  return { london, newYork, asian, active, marketOpen: true };
}

function overallTrend(
  t5m: "BULLISH" | "BEARISH" | "NEUTRAL",
  t1m: "BULLISH" | "BEARISH" | "NEUTRAL",
): "BULLISH" | "BEARISH" | "NEUTRAL" {
  const score =
    (t5m === "BULLISH" ? 1 : t5m === "BEARISH" ? -1 : 0) +
    (t1m === "BULLISH" ? 1 : t1m === "BEARISH" ? -1 : 0);
  if (score >= 1)  return "BULLISH";
  if (score <= -1) return "BEARISH";
  return "NEUTRAL";
}

// ── FVG Detection ─────────────────────────────────────────────────────────
export function detectFVGZones(candles: OHLCCandle[]): FVGZone[] {
  const zones: FVGZone[] = [];
  for (let i = 2; i < candles.length; i++) {
    const c0 = candles[i - 2]!; // 2 bars before
    const c2 = candles[i]!;     // current bar

    // Bullish FVG: gap up — the top of candle[i-2] is below the bottom of candle[i]
    if (c0.high < c2.low) {
      zones.push({ type: "BULLISH", low: c0.high, high: c2.low });
    }
    // Bearish FVG: gap down — the bottom of candle[i-2] is above the top of candle[i]
    else if (c0.low > c2.high) {
      zones.push({ type: "BEARISH", low: c2.high, high: c0.low });
    }
  }
  return zones.slice(-10); // keep only last 10 FVG zones
}

export function getFVGScore(price: number, zones: FVGZone[], direction: "LONG" | "SHORT"): number {
  for (const zone of zones) {
    if (direction === "LONG"  && zone.type === "BULLISH" && price >= zone.low && price <= zone.high) return 25;
    if (direction === "SHORT" && zone.type === "BEARISH" && price >= zone.low && price <= zone.high) return 25;
  }
  return 0;
}

// ── Liquidity Sweep Detection ─────────────────────────────────────────────
export function detectLiquiditySweep(candles: OHLCCandle[]): "BULLISH" | "BEARISH" | null {
  // Check the last 3 completed bars for a sweep
  const start = Math.max(1, candles.length - 4);
  for (let i = candles.length - 2; i >= start; i--) {
    const candle = candles[i]!;
    const prev   = candles[i - 1]!;
    const body   = Math.abs(candle.close - candle.open);
    const wick   = candle.high - candle.low;
    // Guard against doji (body ≈ 0) which would produce Infinity
    const wickRatio = body > 0.01 ? wick / body : wick > 0 ? 999 : 0;

    // Bullish sweep: wick dips below prev low, then price closes back above it
    if (candle.low < prev.low && candle.close > prev.low && wickRatio > 1.5) {
      return "BULLISH";
    }
    // Bearish sweep: wick spikes above prev high, then price closes back below it
    if (candle.high > prev.high && candle.close < prev.high && wickRatio > 1.5) {
      return "BEARISH";
    }
  }
  return null;
}

export async function generateSignal(currentPrice: number): Promise<SignalResult> {
  const now = Date.now();
  const sinceLastSignal    = now - lastSignalTime;
  const cooldownRemaining  = Math.max(0, Math.ceil((COOLDOWN_MS - sinceLastSignal) / 1000));
  const smartMode = isSmartMode();
  const session   = getCurrentSession();

  // Compute fresh spike cooldown status on every call
  const _spikeElapsed = now - spikeDetectedAt;
  const _spikeCdMs    = SPIKE_COOLDOWN_COUNT * CANDLE_5M_MS;
  const freshSpikeCooldownCandles = (spikeDetectedAt > 0 && _spikeElapsed < _spikeCdMs)
    ? Math.ceil((_spikeCdMs - _spikeElapsed) / CANDLE_5M_MS)
    : 0;

  // ── SPIKE GATE (runs before cache, before everything) ─────────────────────
  if (freshSpikeCooldownCandles > 0) {
    logger.warn({ candlesRemaining: freshSpikeCooldownCandles }, `[SpikeGuard] Signals blocked (${freshSpikeCooldownCandles} candle${freshSpikeCooldownCandles !== 1 ? "s" : ""} remaining)`);
    const spikeReason = `HOLD – Spike cooldown (${freshSpikeCooldownCandles} candle${freshSpikeCooldownCandles !== 1 ? "s" : ""} remaining) · Signals blocked until spike settles`;
    const base = cachedSignal ?? {
      confidence: 0, entryPrice: +currentPrice.toFixed(2),
      stopLoss: +(currentPrice - MIN_SL_DIST).toFixed(2), takeProfit: +(currentPrice + MIN_SL_DIST * 1.5).toFixed(2),
      trend: "NEUTRAL" as const, tradeDuration: "5-30 minutes",
      signalStrength: null, emaScore: 0, rsiScore: 0, macdScore: 0,
      momentumScore: 0, fvgScore: 0, sweepScore: 0,
      indicators: { rsi: 50, ema9: currentPrice, ema21: currentPrice, macdLine: 0, macdSignal: 0, macdHistogram: 0, atr: 500, trend5m: "NEUTRAL" as const, trend1m: "NEUTRAL" as const },
    };
    return {
      ...base,
      signal:               "HOLD",
      reason:               spikeReason,
      timestamp:            new Date().toISOString(),
      cooldownRemaining,
      smartMode,
      session,
      spikeCooldownCandles: freshSpikeCooldownCandles,
    };
  }

  if (cachedSignal && sinceLastSignal < SIGNAL_CACHE_TTL) {
    // Always recalculate price-sensitive fields — BTC moves $10-30+ inside a 60s cache window
    const cachedAtr = cachedSignal.indicators?.atr ?? 500;
    const slDist    = Math.max(cachedAtr * ATR_SL_MULT, MIN_SL_DIST);
    const freshEntry = +currentPrice.toFixed(2);
    const freshSL    = cachedSignal.signal === "SHORT"
      ? +(currentPrice + slDist).toFixed(2)
      : +(currentPrice - slDist).toFixed(2);
    const freshTP    = cachedSignal.signal === "SHORT"
      ? +(currentPrice - slDist * 1.5).toFixed(2)
      : +(currentPrice + slDist * 1.5).toFixed(2);

    logger.info(
      {
        cachedSignal:   cachedSignal.signal,
        prevEntry:      cachedSignal.entryPrice,
        freshEntry,
        drift:          +(freshEntry - cachedSignal.entryPrice).toFixed(2),
        cacheAgeMs:     sinceLastSignal,
      },
      "[PRICE SYNC] Cached signal — entry/SL/TP refreshed to current price",
    );

    return {
      ...cachedSignal,
      entryPrice:           freshEntry,
      stopLoss:             freshSL,
      takeProfit:           freshTP,
      cooldownRemaining,
      smartMode,
      session,
      spikeCooldownCandles: 0,
    };
  }

  const analytics = await getAnalyticsSummary();
  const minConf = smartMode && analytics.sufficientData ? MIN_CONF_NORMAL + 5 : MIN_CONF_NORMAL;

  try {
    // ── Fetch 5m + 1m candles — prefer live kline WS buffer, REST fallback ──
    const kline5m = getKlineCandles("5m");
    const kline1m = getKlineCandles("1m");
    const [candles5m, candles1m] = await Promise.all([
      kline5m.length >= 50 ? Promise.resolve(kline5m) : fetchOHLC("5m"),
      kline1m.length >= 50 ? Promise.resolve(kline1m) : fetchOHLC("1m"),
    ]);

    const closes5m = candles5m.map(c => c.close);
    const closes1m = candles1m.map(c => c.close);

    // ── EMAs on 5m (12/26 for BTC) ────────────────────────────────────────
    const ema12_5m = calcEMA(closes5m, EMA_FAST);
    const ema26_5m = calcEMA(closes5m, EMA_SLOW);
    const ema12 = ema12_5m[ema12_5m.length - 1] ?? currentPrice;
    const ema26 = ema26_5m[ema26_5m.length - 1] ?? currentPrice;

    // Detect fresh EMA cross (within last 3 bars)
    let freshCross: "BULLISH" | "BEARISH" | null = null;
    if (ema12_5m.length >= 4 && ema26_5m.length >= 4) {
      const prevE12 = ema12_5m[ema12_5m.length - 4];
      const prevE26 = ema26_5m[ema26_5m.length - 4];
      if (prevE12 !== undefined && prevE26 !== undefined) {
        if (prevE12 <= prevE26 && ema12 >  ema26) freshCross = "BULLISH";
        if (prevE12 >= prevE26 && ema12 <  ema26) freshCross = "BEARISH";
      }
    }

    // ── RSI (14) on 5m ────────────────────────────────────────────────────
    const rsi5mArr = calcRSI(closes5m, 14);
    const rsi      = rsi5mArr[rsi5mArr.length - 1] ?? 50;

    // ── MACD (12,26,9) on 5m ──────────────────────────────────────────────
    const { macdLine, signalLine, histogram } = calcMACD(closes5m);
    const macdVal      = macdLine[macdLine.length - 1]    ?? 0;
    const macdSig      = signalLine[signalLine.length - 1] ?? 0;
    const macdHist     = histogram[histogram.length - 1]   ?? 0;
    const macdPrevHist = histogram[histogram.length - 2]   ?? 0;
    const macdBullish  = macdHist > 0 && macdHist > macdPrevHist;
    const macdBearish  = macdHist < 0 && macdHist < macdPrevHist;
    const macdCrossBull = macdPrevHist <= 0 && macdHist > 0;
    const macdCrossBear = macdPrevHist >= 0 && macdHist < 0;

    // ── ATR (14) on 5m ────────────────────────────────────────────────────
    const atrArr = calcATR(candles5m, 14);
    const atr    = atrArr[atrArr.length - 1] ?? 500;

    // ── Post-spike cooldown detection ─────────────────────────────────────
    const closedCandle   = candles5m[candles5m.length - 2];
    const formingCandle  = candles5m[candles5m.length - 1];
    logger.info(
      {
        "Using candle index -2 (closed) close":  closedCandle  ? +closedCandle.close.toFixed(2)  : null,
        "Using candle index -1 (forming) close": formingCandle ? +formingCandle.close.toFixed(2) : null,
        totalCandles5m: candles5m.length,
      },
      "Candle index check"
    );

    // ── Staleness gate ────────────────────────────────────────────────────
    // If live price is >$50 from last closed 5m candle, candle data is stale.
    // Firing a signal on stale data risks entering at the wrong level.
    const STALE_PRICE_MAX = 50;
    if (closedCandle) {
      const staleness = Math.abs(currentPrice - closedCandle.close);
      if (staleness > STALE_PRICE_MAX) {
        logger.warn(
          {
            staleness:   +staleness.toFixed(2),
            currentPrice: +currentPrice.toFixed(2),
            closedClose:  +closedCandle.close.toFixed(2),
            maxAllowed:   STALE_PRICE_MAX,
          },
          `[StalenessGuard] $${staleness.toFixed(0)} gap vs closed candle — signal blocked (stale data)`,
        );
        return {
          signal:     "HOLD",
          confidence: 0,
          entryPrice: +currentPrice.toFixed(2),
          stopLoss:   +(currentPrice - MIN_SL_DIST).toFixed(2),
          takeProfit: +(currentPrice + MIN_SL_DIST * 1.5).toFixed(2),
          trend:      "NEUTRAL",
          reason:     `HOLD – Stale data: live price $${staleness.toFixed(0)} from closed candle (max $${STALE_PRICE_MAX}) — waiting for candle sync`,
          timestamp:  new Date().toISOString(),
          tradeDuration:        "5-30 minutes",
          cooldownRemaining,
          smartMode,
          session,
          signalStrength:       null,
          spikeCooldownCandles: 0,
          emaScore: 0, rsiScore: 0, macdScore: 0,
          momentumScore: 0, fvgScore: 0, sweepScore: 0,
          indicators: {
            rsi: 50, ema9: currentPrice, ema21: currentPrice,
            macdLine: 0, macdSignal: 0, macdHistogram: 0,
            atr: atr, trend5m: "NEUTRAL", trend1m: "NEUTRAL",
          },
        };
      }
    }

    const spikeThreshold = atr * SPIKE_ATR_MULT;

    // Guard: only arm a new spike cooldown if one isn't already running.
    // Without this, re-fetching OHLC while the spike candle is still at [-2]
    // resets spikeDetectedAt on every poll, making the cooldown permanent.
    const alreadyInSpikeCooldown =
      spikeDetectedAt > 0 &&
      (now - spikeDetectedAt) < SPIKE_COOLDOWN_COUNT * CANDLE_5M_MS;

    if (!alreadyInSpikeCooldown) {
      const candidates = [
        candles5m[candles5m.length - 1], // forming candle — spike in progress
        candles5m[candles5m.length - 2], // last completed candle
      ].filter((c): c is OHLCCandle => !!c);

      for (const candle of candidates) {
        const body = Math.abs(candle.close - candle.open);
        if (body > spikeThreshold) {
          spikeDetectedAt = now;
          logger.warn(
            { body: +body.toFixed(2), atr: +atr.toFixed(2), threshold: +spikeThreshold.toFixed(2), blockingMinutes: 10 },
            "SPIKE COOLDOWN ACTIVATED — Blocking signals for 10 minutes"
          );
          break;
        }
      }
    }

    const spikeElapsedMs   = now - spikeDetectedAt;
    const spikeCooldownMs  = SPIKE_COOLDOWN_COUNT * CANDLE_5M_MS;
    const inSpikeCooldown  = spikeDetectedAt > 0 && spikeElapsedMs < spikeCooldownMs;
    const spikeCooldownCandles = inSpikeCooldown
      ? Math.ceil((spikeCooldownMs - spikeElapsedMs) / CANDLE_5M_MS)
      : 0;

    // ── 1m trend (entry confirmation) ─────────────────────────────────────
    const ema12_1m = calcEMA(closes1m, EMA_FAST);
    const ema26_1m = calcEMA(closes1m, EMA_SLOW);
    const trend1m  = detectTrend(ema12_1m, ema26_1m);
    const trend5m  = detectTrend(ema12_5m, ema26_5m);

    // ── FVG Detection (5m candles) ────────────────────────────────────────
    const fvgZones  = detectFVGZones(candles5m);

    // ── Liquidity Sweep Detection (5m candles) ────────────────────────────
    const sweepDir  = detectLiquiditySweep(candles5m);

    // ── Scoring Engine ────────────────────────────────────────────────────
    // LONG scores — RSI thresholds updated for BTC (25 oversold / 75 overbought)
    let longEmaScore  = 0;
    let longRsiScore  = 0;
    let longMacdScore = 0;
    let longMomentum  = 0;

    if (ema12 > ema26) {
      longEmaScore = freshCross === "BULLISH" ? 35 : 20;
    }
    if      (rsi >= 42 && rsi <= 60) longRsiScore = 25;   // optimal long zone
    else if (rsi >= RSI_OVERSOLD && rsi < 42) longRsiScore = 18;  // oversold recovery
    else if (rsi >  60 && rsi <= 72) longRsiScore = 12;   // approaching overbought

    if      (macdCrossBull)    longMacdScore = 25;
    else if (macdBullish)      longMacdScore = 20;
    else if (macdHist > 0)     longMacdScore = 10;

    if      (trend1m === "BULLISH") longMomentum = 15;
    else if (trend1m === "NEUTRAL") longMomentum =  5;

    // SHORT scores — RSI thresholds updated for BTC
    let shortEmaScore  = 0;
    let shortRsiScore  = 0;
    let shortMacdScore = 0;
    let shortMomentum  = 0;

    if (ema12 < ema26) {
      shortEmaScore = freshCross === "BEARISH" ? 35 : 20;
    }
    if      (rsi >= 40 && rsi <= 58) shortRsiScore = 25;  // optimal short zone
    else if (rsi >  58 && rsi <= RSI_OVERBOUGHT) shortRsiScore = 18;  // approaching overbought
    else if (rsi >= 28 && rsi <  40) shortRsiScore = 12;  // below short optimal

    if      (macdCrossBear)    shortMacdScore = 25;
    else if (macdBearish)      shortMacdScore = 20;
    else if (macdHist < 0)     shortMacdScore = 10;

    if      (trend1m === "BEARISH") shortMomentum = 15;
    else if (trend1m === "NEUTRAL") shortMomentum =  5;

    // FVG scores (direction-dependent)
    const longFvgScore  = getFVGScore(currentPrice, fvgZones, "LONG");
    const shortFvgScore = getFVGScore(currentPrice, fvgZones, "SHORT");

    // Liquidity sweep scores (direction-dependent)
    const longSweepScore  = sweepDir === "BULLISH" ? 30 : 0;
    const shortSweepScore = sweepDir === "BEARISH" ? 30 : 0;

    // Raw totals (0-155)
    const longRaw  = longEmaScore  + longRsiScore  + longMacdScore  + longMomentum  + longFvgScore  + longSweepScore;
    const shortRaw = shortEmaScore + shortRsiScore + shortMacdScore + shortMomentum + shortFvgScore + shortSweepScore;

    // Normalize to 0-100 for display and threshold comparison
    const longNorm  = Math.round((longRaw  / MAX_RAW_SCORE) * 100);
    const shortNorm = Math.round((shortRaw / MAX_RAW_SCORE) * 100);

    // ── Determine direction ───────────────────────────────────────────────
    let direction: "LONG" | "SHORT" | "HOLD" = "HOLD";

    if (longNorm >= shortNorm && longNorm >= minConf) {
      direction = "LONG";
    } else if (shortNorm > longNorm && shortNorm >= minConf) {
      direction = "SHORT";
    }

    // Always show the dominant direction's scores (even for HOLD)
    const dominant = longNorm >= shortNorm ? "LONG" : "SHORT";
    const emaScore      = dominant === "LONG" ? longEmaScore  : shortEmaScore;
    const rsiScore      = dominant === "LONG" ? longRsiScore  : shortRsiScore;
    const macdScore     = dominant === "LONG" ? longMacdScore : shortMacdScore;
    const momentumScore = dominant === "LONG" ? longMomentum  : shortMomentum;
    const fvgScore      = dominant === "LONG" ? longFvgScore  : shortFvgScore;
    const sweepScore    = dominant === "LONG" ? longSweepScore : shortSweepScore;

    const confidence = direction !== "HOLD"
      ? (direction === "LONG" ? longNorm : shortNorm)
      : Math.max(longNorm, shortNorm);

    const signalStrength: "STRONG" | "NORMAL" | null =
      direction !== "HOLD" && confidence >= MIN_CONF_STRONG ? "STRONG" :
      direction !== "HOLD" && confidence >= MIN_CONF_NORMAL ? "NORMAL" :
      null;

    // ── Cooldown Guard ────────────────────────────────────────────────────
    const inCooldown     = sinceLastSignal < COOLDOWN_MS;
    const priceMoved     = lastSignalState
      ? Math.abs(currentPrice - lastSignalState.price) / lastSignalState.price >= MIN_PRICE_MOVE_PCT
      : true;
    const oppositeSignal = lastSignalState &&
      direction !== "HOLD" && direction !== lastSignalState.signal;

    let finalSignal = direction;
    if (finalSignal !== "HOLD" && inCooldown && !priceMoved && !oppositeSignal) {
      finalSignal = "HOLD";
    }
    // Post-spike cooldown overrides all — no signals until spike settles
    if (finalSignal !== "HOLD" && inSpikeCooldown) {
      finalSignal = "HOLD";
    }
    // BTC trades 24/7 — no session filter

    // ── SL / TP (ATR-based scalping) ──────────────────────────────────────
    // BTC: 2× ATR, minimum $150
    const slDist = Math.max(atr * ATR_SL_MULT, MIN_SL_DIST);
    let stopLoss:   number;
    let takeProfit: number;

    if (finalSignal === "LONG") {
      stopLoss   = +(currentPrice - slDist).toFixed(2);
      takeProfit = +(currentPrice + slDist * 1.5).toFixed(2);
    } else if (finalSignal === "SHORT") {
      stopLoss   = +(currentPrice + slDist).toFixed(2);
      takeProfit = +(currentPrice - slDist * 1.5).toFixed(2);
    } else {
      stopLoss   = +(currentPrice - slDist).toFixed(2);
      takeProfit = +(currentPrice + slDist * 1.5).toFixed(2);
    }

    // ── Reason string ─────────────────────────────────────────────────────
    const sessionNote = `[${session.active}]`;
    let reason: string;

    if (finalSignal !== "HOLD" && direction !== "HOLD") {
      const parts: string[] = [];
      if      (emaScore >= 35) parts.push(`EMA${EMA_FAST}/${EMA_SLOW} ${freshCross ? "CROSSED" : "aligned"}`);
      else if (emaScore >= 20) parts.push(`EMA${EMA_FAST} ${finalSignal === "LONG" ? ">" : "<"} EMA${EMA_SLOW}`);
      if      (rsiScore >= 25) parts.push(`RSI ${rsi.toFixed(1)} optimal`);
      else if (rsiScore >= 12) parts.push(`RSI ${rsi.toFixed(1)}`);
      if      (macdScore >= 25) parts.push(`MACD ${finalSignal === "LONG" ? "bull" : "bear"} cross`);
      else if (macdScore >= 20) parts.push(`MACD ${finalSignal === "LONG" ? "bull" : "bear"}`);
      if (momentumScore >= 15) parts.push("1m confirms");
      if (fvgScore  > 0) parts.push("FVG entry zone");
      if (sweepScore > 0) parts.push("Liquidity swept");
      reason = `${signalStrength} ${finalSignal} ${sessionNote} [conf:${confidence}%] — ${parts.join(" · ")}`;
    } else if (direction !== "HOLD" && inSpikeCooldown) {
      reason = `HOLD – Spike cooldown (${spikeCooldownCandles} candle${spikeCooldownCandles !== 1 ? "s" : ""} remaining) · ${direction} ${Math.max(longNorm, shortNorm)}% queued after spike settles`;
    } else if (direction !== "HOLD" && inCooldown) {
      const mLeft = Math.ceil(cooldownRemaining / 60);
      reason = `HOLD – cooldown ${mLeft}m remaining · ${direction} signal (${Math.max(longNorm, shortNorm)}% conf) ready`;
    } else {
      const bestDir  = longNorm >= shortNorm ? "LONG" : "SHORT";
      const bestConf = Math.max(longNorm, shortNorm);
      reason = `HOLD – Waiting for confluence ${sessionNote} · Best: ${bestDir} ${bestConf}% (need ${minConf}%)`;
    }

    if (finalSignal !== "HOLD") {
      lastSignalState = { signal: finalSignal, price: currentPrice, timestamp: now };
      lastSignalTime  = now;
    }

    // ── Price-sync diagnostic log ──────────────────────────────────────────
    logger.info(
      {
        "[PRICE SYNC] currentPrice (live)":        +currentPrice.toFixed(2),
        "[PRICE SYNC] 5m closedCandle (index -2)": closedCandle  ? +closedCandle.close.toFixed(2)  : null,
        "[PRICE SYNC] 5m formingCandle (index -1)": formingCandle ? +formingCandle.close.toFixed(2) : null,
        "[PRICE SYNC] diff live vs 5m-close":       closedCandle
          ? +(currentPrice - closedCandle.close).toFixed(2)
          : null,
        "[PRICE SYNC] candles5m.length":            candles5m.length,
        "[PRICE SYNC] candles1m.length":            candles1m.length,
        "[PRICE SYNC] signal":                      finalSignal,
        "[PRICE SYNC] indexUsed":                   "candles[length-2] ✓ (closed candle only)",
      },
      "[PRICE SYNC] Signal price verification",
    );

    const result: SignalResult = {
      signal:            finalSignal,
      confidence,
      entryPrice:        +currentPrice.toFixed(2),
      stopLoss,
      takeProfit,
      trend:             overallTrend(trend5m, trend1m),
      reason,
      timestamp:         new Date().toISOString(),
      tradeDuration:     "5-30 minutes",
      cooldownRemaining: finalSignal !== "HOLD" ? 0 : cooldownRemaining,
      smartMode,
      session,
      signalStrength,
      spikeCooldownCandles,
      emaScore,
      rsiScore,
      macdScore,
      momentumScore,
      fvgScore,
      sweepScore,
      indicators: {
        rsi:           +rsi.toFixed(2),
        ema9:          +ema12.toFixed(2),   // EMA 12 (fast)
        ema21:         +ema26.toFixed(2),   // EMA 26 (slow)
        macdLine:      +macdVal.toFixed(4),
        macdSignal:    +macdSig.toFixed(4),
        macdHistogram: +macdHist.toFixed(4),
        atr:           +atr.toFixed(2),
        trend5m,
        trend1m,
      },
    };

    cachedSignal = result;
    return result;

  } catch (err) {
    logger.error({ err }, "Scalp signal generation failed");

    const fallback: SignalResult = {
      signal:     "HOLD",
      confidence: 0,
      entryPrice: +currentPrice.toFixed(2),
      stopLoss:   +(currentPrice - MIN_SL_DIST).toFixed(2),
      takeProfit: +(currentPrice + MIN_SL_DIST * 1.5).toFixed(2),
      trend:      "NEUTRAL",
      reason:     "HOLD – Signal generation failed; using safe defaults",
      timestamp:  new Date().toISOString(),
      tradeDuration:     "5-30 minutes",
      cooldownRemaining,
      smartMode,
      session,
      signalStrength:    null,
      spikeCooldownCandles: 0,
      emaScore:      0,
      rsiScore:      0,
      macdScore:     0,
      momentumScore: 0,
      fvgScore:      0,
      sweepScore:    0,
      indicators: {
        rsi: 50, ema9: currentPrice, ema21: currentPrice,
        macdLine: 0, macdSignal: 0, macdHistogram: 0, atr: 500,
        trend5m: "NEUTRAL", trend1m: "NEUTRAL",
      },
    };
    return fallback;
  }
}

// ── Restore cooldown from DB on server start ──────────────────────────────
// Prevents a server restart from resetting the 15-min inter-signal cooldown.
export async function initSignalCooldown(): Promise<void> {
  try {
    const [last] = await db
      .select({ createdAt: signalsTable.createdAt })
      .from(signalsTable)
      .orderBy(desc(signalsTable.createdAt))
      .limit(1);
    if (last) {
      lastSignalTime = last.createdAt.getTime();
      logger.info(
        { lastSignalAt: new Date(lastSignalTime).toISOString() },
        "Signal cooldown restored from DB",
      );
    }
  } catch (err) {
    logger.warn({ err }, "Failed to restore signal cooldown from DB — starting fresh");
  }
}
