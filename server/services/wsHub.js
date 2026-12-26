import { WebSocket, WebSocketServer } from 'ws';

const DEFAULT_RECENT_LIMIT = 500;

/**
 * Manages WebSocket clients per matchId using the `ws` library.
 * Guarantees replay-before-live with zero gaps and zero duplicate balls.
 *
 * Optimizations:
 * - Pre-serializes each broadcast message once (`JSON.stringify` once per ball).
 * - Keeps a small per-match ring buffer of recent balls so simultaneous reconnects
 *   with a recent `since` skip MongoDB Atlas completely (zero thundering herd).
 * - Coalesces concurrent DB replay queries for the same `(matchId, since)` key and
 *   merges `recentBalls` + `entry.buffer` on flush so no live ball can slip through.
 */
export function createWsHub({
  server,
  loadMissedBalls,
  path = '/ws',
  recentLimit = DEFAULT_RECENT_LIMIT,
  logReplay = true,
}) {
  const wss = new WebSocketServer({ server, path });
  const rooms = new Map(); // matchId -> Set<clientEntry>
  const recentBalls = new Map(); // matchId -> Array<{ seq, msg, encoded }>
  const inFlightReplays = new Map(); // `${matchId}:${since}` -> Promise<Array<ball>>

  function getRoom(matchId) {
    if (!rooms.has(matchId)) {
      rooms.set(matchId, new Set());
    }
    return rooms.get(matchId);
  }

  function getRecentList(matchId) {
    if (!recentBalls.has(matchId)) {
      recentBalls.set(matchId, []);
    }
    return recentBalls.get(matchId);
  }

  function recordRecentBall(matchId, msg, encoded) {
    if (!msg || msg.type !== 'ball' || typeof msg.seq !== 'number') return;
    const list = getRecentList(matchId);
    const last = list[list.length - 1];
    if (last && msg.seq <= last.seq) return;
    list.push({ seq: msg.seq, msg, encoded });
    if (list.length > recentLimit) {
      list.splice(0, list.length - recentLimit);
    }
  }

  function seedRecentBalls(matchId, balls) {
    const sorted = [...balls].sort((a, b) => a.seq - b.seq);
    const trimmed = sorted.slice(-recentLimit);
    const list = [];
    for (const ball of trimmed) {
      const msg = ball.type === 'ball' ? ball : { type: 'ball', ...ball };
      list.push({ seq: msg.seq, msg, encoded: JSON.stringify(msg) });
    }
    recentBalls.set(matchId, list);
  }

  function safeSend(ws, payload) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(payload);
    }
  }

  function sendBallIfNew(entry, seq, encoded) {
    if (seq <= entry.lastSentSeq) return;
    entry.lastSentSeq = seq;
    safeSend(entry.ws, encoded);
  }

  function getCoalescedMissedBalls(matchId, since) {
    const key = `${matchId}:${since}`;
    if (!inFlightReplays.has(key)) {
      const promise = Promise.resolve()
        .then(() => loadMissedBalls(matchId, since))
        .finally(() => {
          inFlightReplays.delete(key);
        });
      inFlightReplays.set(key, promise);
    }
    return inFlightReplays.get(key);
  }

  wss.on('connection', async (ws, req) => {
    const connectStart = Date.now();
    const url = new URL(req.url || '/', 'http://localhost');
    const matchId = (url.searchParams.get('matchId') || 'demo').trim();
    const rawSince = url.searchParams.get('since');
    const parsedSince = rawSince === null ? 0 : Number(rawSince);
    const since = Number.isFinite(parsedSince) && parsedSince >= 0 ? Math.floor(parsedSince) : 0;

    const entry = {
      ws,
      matchId,
      state: 'replaying',
      lastSentSeq: since,
      buffer: [],
      isAlive: true,
    };

    const room = getRoom(matchId);
    room.add(entry);

    ws.on('pong', () => {
      entry.isAlive = true;
    });

    ws.on('close', () => {
      room.delete(entry);
      if (room.size === 0) rooms.delete(matchId);
    });

    ws.on('error', () => {
      room.delete(entry);
      if (room.size === 0) rooms.delete(matchId);
    });

    try {
      const recent = getRecentList(matchId);
      const canServeFromMemory = recent.length > 0 && since >= recent[0].seq;

      let sentCount = 0;
      let source = 'memory';

      if (canServeFromMemory) {
        // Fast path: zero DB queries, zero gap between check and live flip.
        // Defer by one event-loop turn so clients that attach `on('message')` right
        // after `open` don't miss instant replay frames.
        await new Promise((resolve) => setImmediate(resolve));
        if (ws.readyState !== WebSocket.OPEN) return;

        for (const item of recent) {
          if (item.seq > entry.lastSentSeq) {
            sendBallIfNew(entry, item.seq, item.encoded);
            sentCount += 1;
          }
        }
        const bufferedBalls = entry.buffer
          .filter((m) => m.msg.type === 'ball')
          .sort((a, b) => a.msg.seq - b.msg.seq);
        const bufferedOther = entry.buffer.filter((m) => m.msg.type !== 'ball');
        entry.buffer = [];

        for (const item of bufferedBalls) {
          if (item.msg.seq > entry.lastSentSeq) {
            sendBallIfNew(entry, item.msg.seq, item.encoded);
            sentCount += 1;
          }
        }
        for (const item of bufferedOther) {
          safeSend(ws, item.encoded);
        }
        entry.state = 'live';
      } else {
        source = 'db';
        // 1) Coalesced DB replay while any live broadcasts queue in entry.buffer.
        const missedBalls = await getCoalescedMissedBalls(matchId, since);

        if (ws.readyState !== WebSocket.OPEN) return;

        // 2) Send every missed ball from DB in ascending seq order.
        for (const ball of missedBalls) {
          const msg = ball.type === 'ball' ? ball : { type: 'ball', ...ball };
          if (msg.seq > entry.lastSentSeq) {
            sendBallIfNew(entry, msg.seq, JSON.stringify(msg));
            sentCount += 1;
          }
        }

        // 3) Also flush any balls recorded in `recentBalls` (covers late joiners sharing
        //    an in-flight DB promise that started before a live ball was broadcast).
        const latestRecent = getRecentList(matchId);
        for (const item of latestRecent) {
          if (item.seq > entry.lastSentSeq) {
            sendBallIfNew(entry, item.seq, item.encoded);
            sentCount += 1;
          }
        }

        // 4) Flush buffered live messages synchronously before flipping to "live".
        //    Because JS is single-threaded, nothing can slip between flush and flip.
        const bufferedBalls = entry.buffer
          .filter((m) => m.msg.type === 'ball')
          .sort((a, b) => a.msg.seq - b.msg.seq);
        const bufferedOther = entry.buffer.filter((m) => m.msg.type !== 'ball');
        entry.buffer = [];

        for (const item of bufferedBalls) {
          if (item.msg.seq > entry.lastSentSeq) {
            sendBallIfNew(entry, item.msg.seq, item.encoded);
            sentCount += 1;
          }
        }
        for (const item of bufferedOther) {
          safeSend(ws, item.encoded);
        }

        entry.state = 'live';
      }

      if (logReplay) {
        const elapsedMs = Date.now() - connectStart;
        console.log(
          `[wsHub] replay matchId=${matchId} since=${since} source=${source} count=${sentCount} ms=${elapsedMs}`
        );
      }
    } catch (err) {
      console.error('[wsHub] Replay failed:', err.message);
      safeSend(ws, JSON.stringify({ type: 'error', message: 'Failed to replay missed balls' }));
      entry.state = 'live';
      entry.buffer = [];
    }
  });

  function broadcast(matchId, message) {
    // Serialize ONCE per broadcast (shared across all clients).
    const encoded = JSON.stringify(message);

    if (message.type === 'ball') {
      recordRecentBall(matchId, message, encoded);
    }

    const room = rooms.get(matchId);
    if (!room || room.size === 0) return;

    for (const entry of room) {
      if (entry.ws.readyState !== WebSocket.OPEN) continue;

      if (entry.state === 'replaying') {
        entry.buffer.push({ msg: message, encoded });
        continue;
      }

      if (message.type === 'ball') {
        sendBallIfNew(entry, message.seq, encoded);
      } else {
        safeSend(entry.ws, encoded);
      }
    }
  }

  function getClientCount(matchId) {
    if (matchId) return rooms.get(matchId)?.size || 0;
    let total = 0;
    for (const room of rooms.values()) total += room.size;
    return total;
  }

  const heartbeat = setInterval(() => {
    for (const room of rooms.values()) {
      for (const entry of room) {
        if (!entry.isAlive) {
          entry.ws.terminate();
          room.delete(entry);
          continue;
        }
        entry.isAlive = false;
        entry.ws.ping();
      }
    }
  }, 30000);
  heartbeat.unref?.();

  function close() {
    clearInterval(heartbeat);
    return new Promise((resolve) => wss.close(resolve));
  }

  return { wss, broadcast, seedRecentBalls, getClientCount, close };
}
