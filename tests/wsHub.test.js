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
    logReplay: false,
    loadMissedBalls: async (_matchId, since) => {
      replayStarted();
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
  ws.on('message', (raw) => received.push(JSON.parse(raw.toString())));

  await replayStartedPromise;

  // Broadcast overlapping ball 5 AND new balls 6 & 7 while client is still replaying.
  wsHub.broadcast('demo', { type: 'ball', matchId: 'demo', seq: 5, runsOffBat: 4 });
  wsHub.broadcast('demo', { type: 'ball', matchId: 'demo', seq: 6, runsOffBat: 6 });
  wsHub.broadcast('demo', { type: 'ball', matchId: 'demo', seq: 7, runsOffBat: 0 });
  wsHub.broadcast('demo', { type: 'commentary', seq: 6, commentary: 'Huge hit!' });

  resolveReplay();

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
  assert.equal(received.find((m) => m.type === 'commentary').seq, 6);

  ws.close();
  await wsHub.close();
  await new Promise((resolve) => server.close(resolve));
});

test('wsHub serves recent clients from memory (0 DB calls) and coalesces simultaneous DB replays with no gaps', async () => {
  const server = http.createServer();
  let dbCalls = 0;
  let resolveDb;
  let dbStarted;
  const dbStartedPromise = new Promise((r) => {
    dbStarted = r;
  });

  const wsHub = createWsHub({
    server,
    logReplay: false,
    loadMissedBalls: async (_matchId, since) => {
      dbCalls += 1;
      dbStarted?.();
      dbStarted = null;
      await new Promise((r) => {
        resolveDb = r;
      });
      return [
        { matchId: 'demo', seq: 11, runsOffBat: 1 },
        { matchId: 'demo', seq: 12, runsOffBat: 4 },
      ].filter((b) => b.seq > since);
    },
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();

  // 1) Seed recent balls [10, 11, 12] -> 20 clients connecting with since=10 hit memory (0 DB calls).
  wsHub.seedRecentBalls('demo', [
    { matchId: 'demo', seq: 10, runsOffBat: 0 },
    { matchId: 'demo', seq: 11, runsOffBat: 1 },
    { matchId: 'demo', seq: 12, runsOffBat: 4 },
  ]);

  const memClients = await Promise.all(
    Array.from({ length: 20 }, () => {
      return new Promise((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=10`);
        const seqs = [];
        ws.on('message', (raw) => {
          const msg = JSON.parse(raw.toString());
          if (msg.type === 'ball') seqs.push(msg.seq);
          if (seqs.length === 2) {
            ws.close();
            resolve(seqs);
          }
        });
      });
    })
  );
  assert.equal(dbCalls, 0);
  for (const seqs of memClients) {
    assert.deepEqual(seqs, [11, 12]);
  }

  // 2) Clear recent balls and connect client A with since=10, broadcast 13 mid-flight,
  //    then connect client B with since=10 (shares the in-flight DB promise!).
  //    Client B MUST still receive 13 via recentBalls with zero gaps and zero duplicates.
  wsHub.seedRecentBalls('demo', []);

  const seqsA = [];
  const wsA = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=10`);
  wsA.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.type === 'ball') seqsA.push(msg.seq);
  });

  await dbStartedPromise;

  // Broadcast live ball 13 BEFORE client B connects while DB query is still running.
  wsHub.broadcast('demo', { type: 'ball', matchId: 'demo', seq: 13, runsOffBat: 6 });

  const seqsB = [];
  const wsB = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=10`);
  wsB.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.type === 'ball') seqsB.push(msg.seq);
  });
  await new Promise((resolve) => wsB.on('open', resolve));

  await new Promise((resolve) => setTimeout(resolve, 20));
  resolveDb();

  await new Promise((resolve) => {
    const check = setInterval(() => {
      if (seqsA.length >= 3 && seqsB.length >= 3) {
        clearInterval(check);
        resolve();
      }
    }, 10);
  });

  assert.equal(dbCalls, 1); // Coalesced into ONE DB query!
  assert.deepEqual(seqsA, [11, 12, 13]);
  assert.deepEqual(seqsB, [11, 12, 13]);

  wsA.close();
  wsB.close();
  await wsHub.close();
  await new Promise((resolve) => server.close(resolve));
});
