import { useBinanceKlines } from "@/hooks/useBinanceKlines";
import { cn } from "@/lib/utils";

export function PerformanceRow() {
  const { perfStats, loading } = useBinanceKlines("1d");

  if (loading) {
    return (
      <div className="flex items-center gap-2 px-4 py-3 border border-white/5 rounded-xl bg-[#0d0f14]">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="flex-1 h-8 bg-white/5 rounded animate-pulse" />
        ))}
      </div>
    );
  }

  return (
    <div className="flex items-stretch border border-white/5 rounded-xl overflow-hidden bg-[#0d0f14]">
      {perfStats.map((stat, i) => (
        <div
          key={stat.label}
          className={cn(
            "flex-1 flex flex-col items-center justify-center py-2.5 px-2 gap-0.5",
            i < perfStats.length - 1 && "border-r border-white/5"
          )}
        >
          <span className="text-[10px] text-muted-foreground/70 font-mono tracking-wide">{stat.label}</span>
          {stat.value === null ? (
            <span className="text-xs font-mono text-muted-foreground/40">--</span>
          ) : (
            <span className={cn(
              "text-xs font-mono font-semibold tabular-nums",
              stat.value >= 0 ? "text-[#0ecb81]" : "text-[#f6465d]"
            )}>
              {stat.value >= 0 ? "+" : ""}{stat.value.toFixed(2)}%
            </span>
          )}
        </div>
      ))}
    </div>
  );
}
