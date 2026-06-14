import { TrendingUp, TrendingDown, Wifi, WifiOff } from "lucide-react";
import { useState, useEffect, useRef } from "react";
import { usePriceStream } from "@/hooks/usePriceStream";
import { useBinanceTicker, formatVolume } from "@/hooks/useBinanceTicker";
import { cn } from "@/lib/utils";

function formatNum(n: number, decimals = 2) {
  return n.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function splitPrice(price: number) {
  const [int, dec] = price.toFixed(2).split(".");
  return { int: int.replace(/\B(?=(\d{3})+(?!\d))/g, ","), dec };
}

export function Header() {
  const { data, connected, error } = usePriceStream();
  const futures = useBinanceTicker();
  const [flashClass, setFlashClass] = useState("");
  const prevPriceRef = useRef<number | null>(null);
  const [blinkOn, setBlinkOn] = useState(true);

  useEffect(() => {
    const id = setInterval(() => setBlinkOn(v => !v), 600);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!data) return;
    if (prevPriceRef.current === null) { prevPriceRef.current = data.price; return; }
    if (data.price !== prevPriceRef.current) {
      const cls = data.direction === "up" ? "flash-up" : data.direction === "down" ? "flash-down" : "";
      prevPriceRef.current = data.price;
      if (cls) {
        setFlashClass(cls);
        const t = setTimeout(() => setFlashClass(""), 350);
        return () => clearTimeout(t);
      }
    }
  }, [data?.price, data?.direction]);

  const isUp = (data?.change ?? 0) >= 0;

  return (
    <>
      <style>{`
        .flash-up   { animation: flash-green 0.35s ease-out; }
        .flash-down { animation: flash-red   0.35s ease-out; }
        @keyframes flash-green { 0% { background-color: rgba(14,203,129,0.25); } 100% { background-color: transparent; } }
        @keyframes flash-red   { 0% { background-color: rgba(246,70,93,0.25);  } 100% { background-color: transparent; } }
      `}</style>

      <header className="sticky top-0 z-50 w-full border-b border-white/5 bg-[#0d0f14] backdrop-blur-xl">
        <div className="container mx-auto px-4 h-[72px] flex items-center justify-between gap-4">

          {/* ── Brand ─────────────────────────────────────────────────────── */}
          <div className="flex items-center gap-3 shrink-0">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-orange-400 to-orange-600 flex items-center justify-center shadow-lg shadow-orange-500/20">
              <span className="text-white font-bold text-lg leading-none">₿</span>
            </div>
            <div className="hidden sm:block">
              <h1 className="text-base font-bold tracking-tight text-foreground leading-none">BTC Scalp AI</h1>
              <div className="flex items-center gap-1.5 mt-1">
                <span
                  className="w-2 h-2 rounded-full transition-colors duration-200"
                  style={{ backgroundColor: blinkOn && connected ? "#22c55e" : connected ? "#16a34a" : "#ef4444" }}
                />
                {(() => {
                  const src = data?.source;
                  const latencyMs = data?.ms ? Math.max(0, Date.now() - data.ms) : null;
                  const label =
                    !connected           ? (error ? "RECONNECTING..." : "CONNECTING…")  :
                    src === "binance_ws" || src === "binance"  ? "BINANCE WS"            :
                    src === "binance_rest"                     ? "BINANCE REST"           :
                    src === "coinbase_ws"                      ? "COINBASE WS"            : "LIVE";
                  const dotColor =
                    !connected           ? "#ef4444" :
                    src === "binance_ws" || src === "binance"  ? "#22c55e" :
                    src === "binance_rest"                     ? "#f59e0b" :
                    src === "coinbase_ws"                      ? "#f97316" : "#6b7280";
                  return (
                    <div className="flex flex-col gap-0.5">
                      <span className="text-[10px] font-mono tracking-widest uppercase" style={{ color: dotColor }}>
                        BTCUSDT PERP · {label}
                      </span>
                      {latencyMs !== null && connected && (
                        <span className="text-[9px] font-mono text-muted-foreground/50">
                          latency {latencyMs < 1000 ? `${latencyMs}ms` : `${(latencyMs / 1000).toFixed(1)}s`}
                        </span>
                      )}
                    </div>
                  );
                })()}
              </div>
            </div>
          </div>

          {/* ── Price block (Bid / Ask + Mark) ────────────────────────────── */}
          <div className="flex items-stretch gap-px rounded-xl overflow-hidden border border-white/8 shrink-0">
            {/* BID */}
            <div className={cn("flex flex-col items-center justify-center bg-[#0a1a0f] px-4 py-1.5 min-w-[120px]", flashClass)}>
              <span className="text-[9px] font-bold tracking-[0.2em] text-[#0ecb81]/60 uppercase mb-0.5">BID</span>
              {data ? (
                <span className="font-mono font-bold leading-none tabular-nums text-[#0ecb81]">
                  <span className="text-lg">{splitPrice(data.bid).int}.</span>
                  <span className="text-xl">{splitPrice(data.bid).dec}</span>
                </span>
              ) : (
                <span className="font-mono text-xl font-bold text-[#0ecb81]/30 animate-pulse">――――</span>
              )}
            </div>

            {/* Spread */}
            <div className="flex flex-col items-center justify-center bg-[#111318] px-3 py-1.5">
              <span className="text-[9px] font-bold tracking-[0.15em] text-muted-foreground/60 uppercase mb-0.5">SPREAD</span>
              <span className="text-xs font-mono font-bold text-orange-400">
                {data ? data.spread.toFixed(2) : "1.00"}
              </span>
            </div>

            {/* ASK */}
            <div className={cn("flex flex-col items-center justify-center bg-[#1a0a0a] px-4 py-1.5 min-w-[120px]", flashClass)}>
              <span className="text-[9px] font-bold tracking-[0.2em] text-[#f6465d]/60 uppercase mb-0.5">ASK</span>
              {data ? (
                <span className="font-mono font-bold leading-none tabular-nums text-[#f6465d]">
                  <span className="text-lg">{splitPrice(data.ask).int}.</span>
                  <span className="text-xl">{splitPrice(data.ask).dec}</span>
                </span>
              ) : (
                <span className="font-mono text-xl font-bold text-[#f6465d]/30 animate-pulse">――――</span>
              )}
            </div>
          </div>

          {/* ── Stats: Change + 24H + Mark + Volume ───────────────────────── */}
          <div className="flex items-center gap-5">
            {data ? (
              <>
                <div className="flex flex-col items-end">
                  <div className={cn(
                    "flex items-center gap-1 text-sm font-bold font-mono tabular-nums",
                    isUp ? "text-[#0ecb81]" : "text-[#f6465d]"
                  )}>
                    {isUp ? <TrendingUp className="w-3.5 h-3.5" /> : <TrendingDown className="w-3.5 h-3.5" />}
                    {data.change > 0 ? "+" : ""}${formatNum(Math.abs(data.change))} ({data.changePercent > 0 ? "+" : ""}{data.changePercent.toFixed(2)}%)
                  </div>
                  <span className="text-[10px] text-muted-foreground/50 font-mono mt-0.5">
                    {new Date(data.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                  </span>
                </div>

                {/* 24H High / Low + Mark Price */}
                <div className="hidden md:flex flex-col text-[11px] font-mono text-muted-foreground gap-1 border-l border-white/8 pl-5">
                  <div className="flex justify-between gap-4">
                    <span className="text-muted-foreground/60">24H HIGH</span>
                    <span className="text-foreground tabular-nums">${formatNum(data.high24h)}</span>
                  </div>
                  <div className="flex justify-between gap-4">
                    <span className="text-muted-foreground/60">24H LOW</span>
                    <span className="text-foreground tabular-nums">${formatNum(data.low24h)}</span>
                  </div>
                  {futures?.markPrice && (
                    <div className="flex justify-between gap-4">
                      <span className="text-muted-foreground/60">MARK</span>
                      <span className="text-orange-400/90 tabular-nums">${formatNum(futures.markPrice)}</span>
                    </div>
                  )}
                </div>

                {/* 24H Vol BTC + USDT */}
                {futures && (
                  <div className="hidden lg:flex flex-col text-[11px] font-mono text-muted-foreground gap-1 border-l border-white/8 pl-5">
                    <div className="flex justify-between gap-4">
                      <span className="text-muted-foreground/60">VOL(BTC)</span>
                      <span className="text-foreground tabular-nums">{formatVolume(futures.volumeBTC)}</span>
                    </div>
                    <div className="flex justify-between gap-4">
                      <span className="text-muted-foreground/60">VOL(USDT)</span>
                      <span className="text-foreground tabular-nums">{formatVolume(futures.volumeUSDT)}</span>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                {error ? (
                  <><WifiOff className="w-4 h-4 text-[#f6465d]" /><span className="text-[#f6465d] text-xs">No connection</span></>
                ) : (
                  <><Wifi className="w-4 h-4 animate-pulse" /><span className="text-xs animate-pulse">Connecting to Binance…</span></>
                )}
              </div>
            )}
          </div>

        </div>
      </header>
    </>
  );
}
