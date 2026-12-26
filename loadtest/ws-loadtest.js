import { WebSocket } from 'ws';

const BASE_URL = (
  process.argv[2] ||
  process.env.LOADTEST_URL ||
  'https://krikbuzz-live-4gbq.onrender.com'
).replace(/\/$/, '');
const CLIENT_COUNT = Number(process.env.CLIENTS || 50);
const DURATION_MS = Number(process.env.DURATION_MS || 60000);
const MATCH_ID = process.env.MATCH_ID || 'demo';

const WS_URL = BASE_URL.replace(/^http/, 'ws');

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

async function run() {
  console.log(`Load test target: ${BASE_URL}`);
  console.log(`Clients: ${CLIENT_COUNT}, Duration: ${DURATION_MS / 1000}s, Match: ${MATCH_ID}`);

  const healthStart = Date.now();
  const healthRes = await fetch(`${BASE_URL}/api/health`);
  if (!healthRes.ok) {
    throw new Error(`Health check failed with HTTP ${healthRes.status}`);
  }
  console.log(`Health check OK (${Date.now() - healthStart}ms)`);

  const matchesRes = await fetch(`${BASE_URL}/api/matches`);
  if (!matchesRes.ok) {
    throw new Error(`GET /api/matches failed with HTTP ${matchesRes.status}`);
  }
  const matchesData = await matchesRes.json();
  const demo = matchesData.matches.find((m) => m.id === MATCH_ID);
  if (!demo) throw new Error(`Match "${MATCH_ID}" not found`);

  const startSeq = demo.lastSeq || 0;
  console.log(`Starting from seq=${startSeq} (${demo.runs}/${demo.wickets}, ${demo.overs} ov)`);

  const clients = [];
  const ballArrivals = new Map(); // seq -> { createdAtMs, over, ballInOver, isWicket, entries: [{clientId, ts}] }
  let totalErrors = 0;

  const openPromises = Array.from({ length: CLIENT_COUNT }, (_, id) => {
    return new Promise((resolve) => {
      const ws = new WebSocket(`${WS_URL}/ws?matchId=${MATCH_ID}&since=${startSeq}`);
      const state = {
        id,
        ws,
        opened: false,
        seen: new Set(),
        duplicates: 0,
        outOfOrder: 0,
        lastSeq: startSeq,
      };
      clients.push(state);

      const timeout = setTimeout(() => resolve(state), 15000);

      ws.on('open', () => {
        clearTimeout(timeout);
        state.opened = true;
        resolve(state);
      });

      ws.on('message', (raw) => {
        const receivedAt = Date.now();
        let msg;
        try {
          msg = JSON.parse(raw.toString());
        } catch {
          return;
        }
        if (msg.type !== 'ball') return;

        if (state.seen.has(msg.seq)) {
          state.duplicates += 1;
          return;
        }
        if (msg.seq < state.lastSeq) {
          state.outOfOrder += 1;
        }
        state.lastSeq = Math.max(state.lastSeq, msg.seq);
        state.seen.add(msg.seq);

        if (!ballArrivals.has(msg.seq)) {
          ballArrivals.set(msg.seq, {
            createdAtMs: msg.createdAt ? Date.parse(msg.createdAt) : null,
            innings: msg.innings,
            over: msg.over,
            ballInOver: msg.ballInOver,
            isWicket: Boolean(msg.isWicket),
            extraType: msg.extraType || 'none',
            entries: [],
          });
        }
        ballArrivals.get(msg.seq).entries.push({ clientId: state.id, ts: receivedAt });
      });

      ws.on('error', () => {
        totalErrors += 1;
        clearTimeout(timeout);
        resolve(state);
      });
    });
  });

  await Promise.all(openPromises);
  const connectedCount = clients.filter((c) => c.opened).length;
  console.log(`Connected: ${connectedCount}/${CLIENT_COUNT} (errors: ${totalErrors})`);

  if (connectedCount === 0) {
    throw new Error('Zero WebSocket clients connected');
  }

  console.log(`Listening for live balls for ${DURATION_MS / 1000}s...`);
  await new Promise((resolve) => setTimeout(resolve, DURATION_MS));

  const endMatchesRes = await fetch(`${BASE_URL}/api/matches`);
  const endMatchesData = await endMatchesRes.json();
  const endDemo = endMatchesData.matches.find((m) => m.id === MATCH_ID);
  const endSeq = endDemo ? endDemo.lastSeq : startSeq;

  for (const c of clients) {
    try {
      c.ws.close();
    } catch {
      // ignore
    }
  }

  const observedSeqs = Array.from(ballArrivals.keys()).sort((a, b) => a - b);
  const spreadMs = [];
  const serverToClientMs = [];
  const deliveriesOver1sFromFirstClient = [];
  const spikesOver1s = [];
  const slowClientCounts = new Map();

  let totalMissed = 0;
  let totalDuplicates = 0;
  let totalOutOfOrder = 0;
  let ballsWithSpreadOver1s = 0;

  for (const seq of observedSeqs) {
    const entry = ballArrivals.get(seq);
    const sorted = [...entry.entries].sort((a, b) => a.ts - b.ts);
    if (sorted.length === 0) continue;

    const firstTs = sorted[0].ts;
    const lastTs = sorted[sorted.length - 1].ts;
    const spread = lastTs - firstTs;
    spreadMs.push(spread);

    const lateForBall = sorted.filter((e) => e.ts - firstTs > 1000);
    for (const late of lateForBall) {
      deliveriesOver1sFromFirstClient.push({ seq, clientId: late.clientId, lagMs: late.ts - firstTs });
      slowClientCounts.set(late.clientId, (slowClientCounts.get(late.clientId) || 0) + 1);
    }

    if (spread > 1000) {
      ballsWithSpreadOver1s += 1;
      // Show top 5 slowest clients on this ball + whether it was a single socket or cluster.
      const lags = sorted.map((e) => e.ts - firstTs);
      spikesOver1s.push({
        seq,
        innings: entry.innings,
        over: `${entry.over - 1}.${entry.ballInOver}`,
        isWicket: entry.isWicket,
        extraType: entry.extraType,
        spreadMs: spread,
        clientsOver1s: lateForBall.length,
        p50LagMs: percentile(lags, 50),
        p95LagMs: percentile(lags, 95),
        maxLagMs: spread,
        slowestClients: sorted.slice(-5).map((e) => ({ id: e.clientId, lagMs: e.ts - firstTs })),
      });
    }

    if (entry.createdAtMs !== null) {
      for (const e of sorted) {
        serverToClientMs.push(e.ts - entry.createdAtMs);
      }
    }
  }

  for (const c of clients) {
    if (!c.opened) continue;
    totalDuplicates += c.duplicates;
    totalOutOfOrder += c.outOfOrder;
    for (const seq of observedSeqs) {
      if (!c.seen.has(seq)) {
        totalMissed += 1;
      }
    }
  }

  spreadMs.sort((a, b) => a - b);
  serverToClientMs.sort((a, b) => a - b);

  // Estimate clock skew conservatively using the fastest delivery seen in this run.
  const minRawDelta = serverToClientMs.length > 0 ? serverToClientMs[0] : 0;
  const skewAdjustedOver1s = serverToClientMs.filter((d) => d - minRawDelta > 1000).length;

  const gapsInObserved = [];
  for (let i = 1; i < observedSeqs.length; i += 1) {
    if (observedSeqs[i] !== observedSeqs[i - 1] + 1) {
      gapsInObserved.push([observedSeqs[i - 1], observedSeqs[i]]);
    }
  }

  const repeatSlowClients = Array.from(slowClientCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([clientId, count]) => ({ clientId, lateBallCount: count }));

  const report = {
    target: BASE_URL,
    timestamp: new Date().toISOString(),
    clientsRequested: CLIENT_COUNT,
    clientsConnected: connectedCount,
    wsErrors: totalErrors,
    durationSeconds: DURATION_MS / 1000,
    startSeq,
    endSeq,
    ballsObserved: observedSeqs.length,
    seqRange: observedSeqs.length > 0 ? `${observedSeqs[0]}..${observedSeqs[observedSeqs.length - 1]}` : 'none',
    totalExpectedDeliveries: connectedCount * observedSeqs.length,
    totalMissedBalls: totalMissed,
    totalDuplicates,
    totalOutOfOrder,
    gapsInObservedSeqs: gapsInObserved,
    ballsWithSpreadOver1s,
    deliveriesOver1sFromFirstClient: deliveriesOver1sFromFirstClient.length,
    deliveriesOver1sRawCreatedAt: serverToClientMs.filter((d) => d > 1000).length,
    deliveriesOver1sSkewAdjusted: skewAdjustedOver1s,
    fanOutSpreadMs: {
      p50: percentile(spreadMs, 50),
      p95: percentile(spreadMs, 95),
      max: spreadMs[spreadMs.length - 1] || 0,
    },
    createdAtToClientMs_noteClockSkew: {
      min: minRawDelta,
      p50: percentile(serverToClientMs, 50),
      p95: percentile(serverToClientMs, 95),
      max: serverToClientMs[serverToClientMs.length - 1] || 0,
    },
    repeatSlowClients,
    spikesOver1s,
  };

  console.log('\n=== LOAD TEST REPORT ===');
  console.log(JSON.stringify(report, null, 2));
}

run().catch((err) => {
  console.error('Load test failed:', err.message);
  process.exit(1);
});
