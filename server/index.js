import http from 'node:http';
import { createApp } from './app.js';
import { config, validateConfig } from './config.js';
import { connectDB, disconnectDB, seedAdmin } from './db.js';
import { Ball } from './models/Ball.js';
import { generateBallCommentary } from './services/ai.js';
import { ensureDemoMatch, loadMissedBalls, startDemoSimulator } from './services/simulator.js';
import { scoreOverPredictions } from './services/predictions.js';
import { createWsHub } from './services/wsHub.js';

async function start() {
  validateConfig();
  await connectDB();
  await seedAdmin();
  await ensureDemoMatch();

  let wsHub = null;
  const onBall = (matchId, ballPayload, context) => {
    // 1) Broadcast ball immediately (never delayed by AI or scoring).
    wsHub?.broadcast(matchId, ballPayload);

    // 2) Generate/reuse cached 1-line AI commentary asynchronously.
    //    Sent as type "commentary" with the ball's seq — NEVER as another "ball".
    generateBallCommentary(ballPayload)
      .then(async (result) => {
        if (!result || !result.commentary || result.commentary === ballPayload.commentary) {
          return;
        }
        await Ball.updateOne(
          { matchId, seq: ballPayload.seq },
          { $set: { commentary: result.commentary } }
        );
        wsHub?.broadcast(matchId, {
          type: 'commentary',
          matchId,
          seq: ballPayload.seq,
          commentary: result.commentary,
        });
      })
      .catch((err) => console.error('[ai/commentary] failed:', err.message));

    // 3) Score predictions when an over completes or an innings ends early.
    if (context?.overEnded || context?.inningsComplete) {
      scoreOverPredictions({
        matchId,
        loop: ballPayload.loop,
        innings: ballPayload.innings,
        over: ballPayload.over,
      })
        .then((summary) => {
          if (summary) {
            wsHub?.broadcast(matchId, { type: 'prediction_scored', ...summary });
          }
        })
        .catch((err) => console.error('[predictions] scoring failed:', err.message));
    }
  };

  const onChat = (matchId, chatPayload) => {
    wsHub?.broadcast(matchId, chatPayload);
  };

  const app = createApp({ onBall, onChat });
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
