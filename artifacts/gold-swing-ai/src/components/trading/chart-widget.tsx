import { useCallback } from "react";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { LiveTickChart } from "./live-tick-chart";
import type { BinanceInterval } from "@/hooks/useBinanceKlines";

type Tab = "ticks" | "ohlc";

// tv = TradingView interval string, binance = Binance API interval
export interface Timeframe {
  label:   string;
  tv:      string;
  binance: BinanceInterval;
}

export const TIMEFRAMES: Timeframe[] = [
  { label: "15m", tv: "15",  binance: "15m" },
  { label: "1H",  tv: "60",  binance: "1h"  },
  { label: "4H",  tv: "240", binance: "4h"  },
  { label: "1D",  tv: "1D",  binance: "1d"  },
];

function buildChartUrl(interval: string): string {
  const params = new URLSearchParams({
    symbol:              "BINANCE:BTCUSDTPERP",
    interval,
    timezone:            "Etc/UTC",
    theme:               "dark",
    style:               "1",
    locale:              "en",
    toolbar_bg:          "131722",
    backgroundColor:     "rgba(19,23,34,1)",
    gridColor:           "rgba(255,255,255,0.04)",
    enable_publishing:   "false",
    hide_top_toolbar:    "false",
    hide_legend:         "false",
    save_image:          "false",
    allow_symbol_change: "false",
    withdateranges:      "true",
    hide_volume:         "false",
    no_referral_id:      "true",
    calendar:            "false",
    hide_market_status:  "true",
  });
  return `https://s.tradingview.com/widgetembed/?${params.toString()}`;
}

interface Props {
  tab:        Tab;
  onTabChange: (t: Tab) => void;
  timeframe:  Timeframe;
  onTimeframeChange: (tf: Timeframe) => void;
  iframeKey:  number;
}

export function ChartWidget({ tab, onTabChange, timeframe, onTimeframeChange, iframeKey }: Props) {
  const handleTimeframe = useCallback((tf: Timeframe) => {
    onTimeframeChange(tf);
  }, [onTimeframeChange]);

  return (
    <Card className="flex flex-col h-full overflow-hidden border-white/5 bg-card/50 backdrop-blur-sm">
      {/* ── Header ──────────────────────────────────────────────────────────── */}
      <div className="flex items-center justify-between p-4 border-b border-white/5 bg-black/20 gap-3 flex-wrap">
        <h2 className="font-semibold text-foreground shrink-0">BTCUSDT Perp · Live Chart</h2>

        <div className="flex items-center gap-3 ml-auto">
          {/* Tab switcher */}
          <div className="flex bg-black/40 rounded-lg p-1 border border-white/5">
            <button
              onClick={() => onTabChange("ticks")}
              data-testid="tab-live-ticks"
              className={cn(
                "px-3 py-1.5 text-xs font-semibold rounded-md transition-all duration-200 flex items-center gap-1.5",
                tab === "ticks"
                  ? "bg-orange-500 text-black shadow-md shadow-orange-500/20"
                  : "text-muted-foreground hover:text-foreground hover:bg-white/5"
              )}
            >
              <span className={cn("w-1.5 h-1.5 rounded-full", tab === "ticks" ? "bg-black animate-pulse" : "bg-muted-foreground")} />
              LIVE TICKS
            </button>
            <button
              onClick={() => onTabChange("ohlc")}
              data-testid="tab-ohlc"
              className={cn(
                "px-3 py-1.5 text-xs font-semibold rounded-md transition-all duration-200",
                tab === "ohlc"
                  ? "bg-primary text-primary-foreground shadow-md shadow-primary/20"
                  : "text-muted-foreground hover:text-foreground hover:bg-white/5"
              )}
            >
              OHLC
            </button>
          </div>

          {/* Timeframe buttons — only shown on OHLC tab */}
          {tab === "ohlc" && (
            <div className="flex bg-black/40 rounded-lg p-1 border border-white/5">
              {TIMEFRAMES.map((tf) => (
                <button
                  key={tf.tv}
                  onClick={() => handleTimeframe(tf)}
                  data-testid={`timeframe-${tf.label}`}
                  className={cn(
                    "px-3 py-1.5 text-xs font-semibold rounded-md transition-all duration-200",
                    timeframe.tv === tf.tv
                      ? "bg-primary text-primary-foreground shadow-md shadow-primary/20"
                      : "text-muted-foreground hover:text-foreground hover:bg-white/5"
                  )}
                >
                  {tf.label}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* ── Content ──────────────────────────────────────────────────────────── */}
      <div className="flex-grow min-h-[480px] w-full relative bg-[#131722]">
        {/* Live Tick Chart */}
        <div className={cn("absolute inset-0", tab === "ticks" ? "block" : "hidden")}>
          <LiveTickChart />
        </div>

        {/* TradingView OHLC */}
        <div className={cn("absolute inset-0", tab === "ohlc" ? "block" : "hidden")}>
          <iframe
            key={iframeKey}
            src={buildChartUrl(timeframe.tv)}
            className="w-full h-full border-0"
            title="BTCUSDT OHLC Chart"
            allowFullScreen
            loading="eager"
            referrerPolicy="no-referrer-when-downgrade"
          />
        </div>
      </div>
    </Card>
  );
}
