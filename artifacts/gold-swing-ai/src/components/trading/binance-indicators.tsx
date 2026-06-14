import { useBinanceKlines, type BinanceInterval } from "@/hooks/useBinanceKlines";
import { useBinanceTicker, formatVolume } from "@/hooks/useBinanceTicker";
import {
  ResponsiveContainer, LineChart, Line, ComposedChart, Bar, Cell,
  ReferenceLine, XAxis, YAxis, Tooltip,
} from "recharts";
import { format } from "date-fns";

interface Props { interval: BinanceInterval }

function fmtTime(ts: number, interval: BinanceInterval) {
  if (interval === "1d") return format(new Date(ts), "MMM d");
  return format(new Date(ts), "MMM d HH:mm");
}

export function BinanceIndicators({ interval }: Props) {
  const { stochRSI, volumeData, loading } = useBinanceKlines(interval);
  const ticker = useBinanceTicker();

  const lastK = stochRSI.length ? stochRSI[stochRSI.length - 1].k : null;
  const lastD = stochRSI.length ? stochRSI[stochRSI.length - 1].d : null;

  const lastVol = volumeData.length ? volumeData[volumeData.length - 1] : null;
  const lastMa5 = lastVol?.ma5;
  const lastMa10 = lastVol?.ma10;

  const chartFmt = (ts: number) => fmtTime(ts, interval);

  return (
    <div className="flex flex-col gap-0 border border-white/5 rounded-xl overflow-hidden bg-[#0d0f14]">

      {/* ── StochRSI Panel ──────────────────────────────────────────────────── */}
      <div className="border-b border-white/5">
        <div className="flex items-center gap-4 px-4 py-2">
          <span className="text-[11px] font-bold text-muted-foreground tracking-wide uppercase">StochRSI</span>
          {lastK !== null && (
            <span className="text-[11px] font-mono text-[#F0B90B]">
              STOCHRSI: {lastK.toFixed(1)}
            </span>
          )}
          {lastD !== null && (
            <span className="text-[11px] font-mono text-[#9B59B6]">
              MASTOCHRSI: {lastD.toFixed(1)}
            </span>
          )}
        </div>
        <div className="h-[80px] px-2 pb-2">
          {loading || stochRSI.length === 0 ? (
            <div className="h-full flex items-center justify-center">
              <div className="w-4 h-4 border-2 border-[#F0B90B]/40 border-t-[#F0B90B] rounded-full animate-spin" />
            </div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={stochRSI} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                <XAxis dataKey="time" hide tickFormatter={chartFmt} />
                <YAxis domain={[0, 100]} hide />
                <Tooltip
                  contentStyle={{ background: "#1e2329", border: "1px solid #2b3139", borderRadius: 6, fontSize: 11 }}
                  labelFormatter={v => chartFmt(Number(v))}
                  formatter={(val: number, name: string) => [val.toFixed(1), name === "k" ? "StochRSI K" : "StochRSI D"]}
                />
                <ReferenceLine y={80} stroke="#444" strokeDasharray="3 3" strokeWidth={1} />
                <ReferenceLine y={50} stroke="#333" strokeDasharray="2 4" strokeWidth={1} />
                <ReferenceLine y={20} stroke="#444" strokeDasharray="3 3" strokeWidth={1} />
                <Line type="monotone" dataKey="k" stroke="#F0B90B" dot={false} strokeWidth={1.5} isAnimationActive={false} />
                <Line type="monotone" dataKey="d" stroke="#9B59B6" dot={false} strokeWidth={1.5} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          )}
        </div>
      </div>

      {/* ── Volume Panel ───────────────────────────────────────────────────── */}
      <div>
        <div className="flex items-center gap-4 px-4 py-2">
          <span className="text-[11px] font-bold text-muted-foreground tracking-wide uppercase">Volume</span>
          {ticker && (
            <>
              <span className="text-[11px] font-mono text-muted-foreground">
                Vol(BTC): <span className="text-foreground">{formatVolume(ticker.volumeBTC)}</span>
              </span>
              <span className="text-[11px] font-mono text-muted-foreground">
                Vol(USDT): <span className="text-foreground">{formatVolume(ticker.volumeUSDT)}</span>
              </span>
            </>
          )}
          {lastMa5 !== null && lastMa5 !== undefined && (
            <span className="text-[11px] font-mono text-[#F0B90B]">
              MA(5): {formatVolume(lastMa5)}
            </span>
          )}
          {lastMa10 !== null && lastMa10 !== undefined && (
            <span className="text-[11px] font-mono text-[#9B59B6]">
              MA(10): {formatVolume(lastMa10)}
            </span>
          )}
        </div>
        <div className="h-[80px] px-2 pb-2">
          {loading || volumeData.length === 0 ? (
            <div className="h-full flex items-center justify-center">
              <div className="w-4 h-4 border-2 border-[#F0B90B]/40 border-t-[#F0B90B] rounded-full animate-spin" />
            </div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={volumeData} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                <XAxis dataKey="time" hide tickFormatter={chartFmt} />
                <YAxis hide />
                <Tooltip
                  contentStyle={{ background: "#1e2329", border: "1px solid #2b3139", borderRadius: 6, fontSize: 11 }}
                  labelFormatter={v => chartFmt(Number(v))}
                  formatter={(val: number, name: string) => {
                    if (name === "volume") return [formatVolume(val) + " BTC", "Volume"];
                    if (name === "ma5")    return [formatVolume(val) + " BTC", "MA(5)"];
                    if (name === "ma10")   return [formatVolume(val) + " BTC", "MA(10)"];
                    return [val, name];
                  }}
                />
                <Bar dataKey="volume" isAnimationActive={false}>
                  {volumeData.map((entry, index) => (
                    <Cell
                      key={index}
                      fill={entry.isUp ? "rgba(14,203,129,0.55)" : "rgba(246,70,93,0.55)"}
                    />
                  ))}
                </Bar>
                <Line type="monotone" dataKey="ma5"  stroke="#F0B90B" dot={false} strokeWidth={1.5} isAnimationActive={false} connectNulls />
                <Line type="monotone" dataKey="ma10" stroke="#9B59B6" dot={false} strokeWidth={1.5} isAnimationActive={false} connectNulls />
              </ComposedChart>
            </ResponsiveContainer>
          )}
        </div>
      </div>
    </div>
  );
}
