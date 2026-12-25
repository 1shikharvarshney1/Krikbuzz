import http from 'node:http';
import { createApp } from './app.js';
import { config, validateConfig } from './config.js';
import { connectDB, disconnectDB, seedAdmin } from './db.js';
import { ensureDemoMatch, loadMissedBalls, startDemoSimulator } from './services/simulator.js';
import { createWsHub } from './services/wsHub.js';

async function start() {
  validateConfig();
  await connectDB();
  await seedAdmin();
  await ensureDemoMatch();

  let wsHub = null;
  const onBall = (matchId, ballPayload) => {
    wsHub?.broadcast(matchId, ballPayload);
  };

  const app = createApp({ onBall });
  const server = http.createServer(app);
  wsHub = createWsHub({ server, loadMissedBalls });

  const simulator = startDemoSimulator({
    intervalMs: config.simIntervalMs,
    onBall,
  });

  server.listen(config.port, () => {
    console.log(`[server] Krikbuzz Live listening on http://localhost:${config.port}`);
    console.log(`[server] Demo simulator running every ${simulator.intervalMs}ms`);
  });

  const shutdown = async () => {
    console.log('[server] Shutting down...');
    simulator.stop();
    await wsHub.close();
    server.close(async () => {
      await disconnectDB();
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

start().catch((err) => {
  console.error('[server] Failed to start:', err);
  process.exit(1);
});
