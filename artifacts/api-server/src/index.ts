import app from "./app";
import { logger } from "./lib/logger";
import { setupWebSocketServer } from "./lib/priceWebSocket.js";
import { startPolygonStream } from "./lib/polygonStream.js";
import { startTwelveDataStream } from "./lib/twelveDataStream.js";
import { startBinanceKlineStream } from "./lib/binanceKlineStream.js";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error("PORT environment variable is required but was not provided.");
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

const server = app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }
  logger.info({ port }, "Server listening");
});

// Attach WebSocket server for frontend real-time price feed
setupWebSocketServer(server);

// Kline WS (1m+5m candles) with REST + Coinbase fallbacks — used by signal engine
startBinanceKlineStream().catch(err => logger.warn({ err }, "Kline stream init failed"));
// Ticker WS (price ticks) for SSE/WS feed to frontend
startTwelveDataStream();
// REST gap-filler — fires only when ticker WS is silent >3s
startPolygonStream();
