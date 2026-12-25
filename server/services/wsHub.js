import { WebSocket, WebSocketServer } from 'ws';

/**
 * Manages WebSocket clients per matchId using the `ws` library.
 * Guarantees replay-before-live with zero gaps and zero duplicate balls.
 */
export function createWsHub({ server, loadMissedBalls, path = '/ws' }) {
  const wss = new WebSocketServer({ server, path });
  const rooms = new Map(); // matchId -> Set<clientEntry>

  function getRoom(matchId) {
    if (!rooms.has(matchId)) {
      rooms.set(matchId, new Set());
    }
    return rooms.get(matchId);
  }

  function safeSend(ws, payload) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(payload);
    }
  }

  function sendBallIfNew(entry, msg) {
    if (msg.seq <= entry.lastSentSeq) return;
    entry.lastSentSeq = msg.seq;
    safeSend(entry.ws, JSON.stringify(msg));
  }

  wss.on('connection', async (ws, req) => {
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
      // 1) Read all missed balls from DB while any live broadcasts queue in entry.buffer.
      const missedBalls = await loadMissedBalls(matchId, since);

      if (ws.readyState !== WebSocket.OPEN) return;

      // 2) Send every missed ball in ascending seq order.
      for (const ball of missedBalls) {
        sendBallIfNew(entry, { type: 'ball', ...ball });
      }

      // 3) Flush buffered live messages synchronously before flipping to "live".
      //    Because JS is single-threaded, nothing can slip between flush and flip.
      const bufferedBalls = entry.buffer
        .filter((m) => m.type === 'ball')
        .sort((a, b) => a.seq - b.seq);
      const bufferedOther = entry.buffer.filter((m) => m.type !== 'ball');
      entry.buffer = [];

      for (const ballMsg of bufferedBalls) {
        sendBallIfNew(entry, ballMsg);
      }
      for (const otherMsg of bufferedOther) {
        safeSend(ws, JSON.stringify(otherMsg));
      }

      entry.state = 'live';
    } catch (err) {
      console.error('[wsHub] Replay failed:', err.message);
      safeSend(ws, JSON.stringify({ type: 'error', message: 'Failed to replay missed balls' }));
      entry.state = 'live';
      entry.buffer = [];
    }
  });

  function broadcast(matchId, message) {
    const room = rooms.get(matchId);
    if (!room || room.size === 0) return;

    const encoded = message.type === 'ball' ? null : JSON.stringify(message);

    for (const entry of room) {
      if (entry.ws.readyState !== WebSocket.OPEN) continue;

      if (entry.state === 'replaying') {
        entry.buffer.push(message);
        continue;
      }

      if (message.type === 'ball') {
        sendBallIfNew(entry, message);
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

  // Heartbeat to drop dead connections.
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

  return { wss, broadcast, getClientCount, close };
}
