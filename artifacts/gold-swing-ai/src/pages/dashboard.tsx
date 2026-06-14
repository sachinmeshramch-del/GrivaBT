import { useState, useCallback } from "react";
import { Header } from "@/components/layout/header";
import { ChartWidget, TIMEFRAMES, type Timeframe } from "@/components/trading/chart-widget";
import { SignalPanel } from "@/components/trading/signal-panel";
import { IndicatorsRow } from "@/components/trading/indicators-row";
import { HistoryTable } from "@/components/trading/history-table";
import { AnalyticsPanel } from "@/components/trading/analytics-panel";
import { BinanceIndicators } from "@/components/trading/binance-indicators";
import { PerformanceRow } from "@/components/trading/performance-row";
import { motion } from "framer-motion";

type Tab = "ticks" | "ohlc";

export default function Dashboard() {
  const [tab, setTab]             = useState<Tab>("ohlc");
  const [timeframe, setTimeframe] = useState<Timeframe>(TIMEFRAMES[0]); // default 15m
  const [iframeKey, setIframeKey] = useState(0);

  const handleTimeframeChange = useCallback((tf: Timeframe) => {
    setTimeframe(tf);
    setIframeKey(k => k + 1);
  }, []);

  return (
    <div className="min-h-screen bg-background flex flex-col">
      <Header />

      <main className="flex-grow container mx-auto px-4 py-6 md:py-8 flex flex-col gap-6 md:gap-8">

        {/* Top Section: Chart (left) + Signal Panel (right) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8">
          <motion.div
            className="lg:col-span-7 xl:col-span-8 h-[500px] lg:h-auto min-h-[500px]"
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5 }}
          >
            <ChartWidget
              tab={tab}
              onTabChange={setTab}
              timeframe={timeframe}
              onTimeframeChange={handleTimeframeChange}
              iframeKey={iframeKey}
            />
          </motion.div>

          <motion.div
            className="lg:col-span-5 xl:col-span-4"
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, delay: 0.1 }}
          >
            <SignalPanel />
          </motion.div>
        </div>

        {/* Binance-style Indicator panels: StochRSI + Volume */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, delay: 0.15 }}
        >
          <BinanceIndicators interval={timeframe.binance} />
        </motion.div>

        {/* Performance row: Today, 7D, 30D, 90D, 180D, 1Y */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, delay: 0.18 }}
        >
          <PerformanceRow />
        </motion.div>

        {/* Signal History */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, delay: 0.2 }}
        >
          <HistoryTable />
        </motion.div>

        {/* Indicators Row */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, delay: 0.3 }}
        >
          <IndicatorsRow />
        </motion.div>

        {/* Analytics Panel */}
        <motion.div
          className="pb-12"
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, delay: 0.35 }}
        >
          <AnalyticsPanel />
        </motion.div>

      </main>
    </div>
  );
}
