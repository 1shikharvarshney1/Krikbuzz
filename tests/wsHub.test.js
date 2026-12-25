import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { WebSocket } from 'ws';
import { createWsHub } from '../server/services/wsHub.js';

test('wsHub replays missed balls before live balls with no gaps or duplicates', async () => {
  const server = http.createServer();
  let resolveReplay;
  let replayStarted;
  const replayStartedPromise = new Promise((r) => {
    replayStarted = r;
  });

  const wsHub = createWsHub({
    server,
    loadMissedBalls: async (_matchId, since) => {
      replayStarted();
      // Simulate slow DB read so live balls arrive mid-replay.
      await new Promise((r) => {
        resolveReplay = r;
      });
      return [
        { matchId: 'demo', seq: 3, runsOffBat: 0 },
        { matchId: 'demo', seq: 4, runsOffBat: 1 },
        { matchId: 'demo', seq: 5, runsOffBat: 4 },
      ].filter((b) => b.seq > since);
    },
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();

  const received = [];
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=2`);

  ws.on('message', (raw) => {
    received.push(JSON.parse(raw.toString()));
  });

  await replayStartedPromise;

  // Broadcast overlapping ball 5 AND new balls 6 & 7 while client is still replaying.
  wsHub.broadcast('demo', { type: 'ball', matchId: 'demo', seq: 5, runsOffBat: 4 });
  wsHub.broadcast('demo', { type: 'ball', matchId: 'demo', seq: 6, runsOffBat: 6 });
  wsHub.broadcast('demo', { type: 'ball', matchId: 'demo', seq: 7, runsOffBat: 0 });
  wsHub.broadcast('demo', { type: 'commentary', seq: 6, commentary: 'Huge hit!' });

  // Now finish DB replay.
  resolveReplay();

  // Wait until all 5 balls + 1 commentary arrive, then send one more live ball.
  await new Promise((resolve) => {
    const check = setInterval(() => {
      if (received.length >= 6) {
        clearInterval(check);
        resolve();
      }
    }, 10);
  });

  wsHub.broadcast('demo', { type: 'ball', matchId: 'demo', seq: 8, runsOffBat: 2 });

  await new Promise((resolve) => {
    const check = setInterval(() => {
      if (received.length >= 7) {
        clearInterval(check);
        resolve();
      }
    }, 10);
  });

  const ballSeqs = received.filter((m) => m.type === 'ball').map((m) => m.seq);
  assert.deepEqual(ballSeqs, [3, 4, 5, 6, 7, 8]);

  const comm = received.find((m) => m.type === 'commentary');
  assert.equal(comm.seq, 6);

  ws.close();
  await wsHub.close();
  await new Promise((resolve) => server.close(resolve));
});
