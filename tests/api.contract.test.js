import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { WebSocket } from 'ws';
import { createApp } from '../server/app.js';
import { config } from '../server/config.js';
import { connectDB, disconnectDB, seedAdmin } from '../server/db.js';
import { Ball } from '../server/models/Ball.js';
import { ensureDemoMatch, loadMissedBalls } from '../server/services/simulator.js';
import { createWsHub } from '../server/services/wsHub.js';

let mongod;
let server;
let wsHub;
let baseUrl;
let wsBaseUrl;

test.before(async () => {
  config.adminEmail = 'admin@test.local';
  config.adminPassword = 'TestAdminPassword123!';
  config.adminName = 'Test Admin';
  config.jwtSecret = 'test-jwt-secret-key';

  if (process.env.TEST_MONGODB_URI) {
    await connectDB(process.env.TEST_MONGODB_URI);
  } else {
    mongod = await MongoMemoryServer.create();
    await connectDB(mongod.getUri());
  }

  await seedAdmin();
  await ensureDemoMatch();

  const onBall = (matchId, ballPayload) => {
    wsHub.broadcast(matchId, ballPayload);
  };

  const app = createApp({ onBall });
  server = http.createServer(app);
  wsHub = createWsHub({ server, loadMissedBalls });

  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
  wsBaseUrl = `ws://127.0.0.1:${port}`;
});

test.after(async () => {
  await wsHub?.close();
  await new Promise((resolve) => server?.close(resolve));
  await disconnectDB();
  await mongod?.stop();
});

test('contract: health, auth roles, admin simulate, balls replay, WS stream, and TTL index', async () => {
  // 1) Health check
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  assert.deepEqual(await healthRes.json(), { status: 'ok' });

  // 2) Signup ALWAYS creates a fan (even if role: "admin" is sent)
  const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'fan@test.local',
      password: 'FanPassword123!',
      name: 'Cricket Fan',
      role: 'admin',
    }),
  });
  assert.equal(signupRes.status, 201);
  const signupData = await signupRes.json();
  assert.ok(signupData.token);
  assert.equal(signupData.user.role, 'fan');

  // Duplicate signup rejected with 409
  const dupRes = await fetch(`${baseUrl}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'fan@test.local',
      password: 'FanPassword123!',
      name: 'Duplicate',
    }),
  });
  assert.equal(dupRes.status, 409);

  // 3) Admin login succeeds
  const adminLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: config.adminEmail,
      password: config.adminPassword,
    }),
  });
  assert.equal(adminLoginRes.status, 200);
  const adminData = await adminLoginRes.json();
  assert.equal(adminData.user.role, 'admin');

  // Wrong password rejected with 401
  const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: config.adminEmail, password: 'wrong' }),
  });
  assert.equal(badLogin.status, 401);

  // 4) GET /api/matches is public and includes demo (20 overs)
  const matchesRes = await fetch(`${baseUrl}/api/matches`);
  assert.equal(matchesRes.status, 200);
  const matchesData = await matchesRes.json();
  const demo = matchesData.matches.find((m) => m.id === 'demo');
  assert.ok(demo);
  assert.equal(demo.oversPerInnings, 20);
  assert.equal(demo.currentOver, 1);

  // 5) POST /api/matches/demo/simulate enforces auth + admin role
  const noAuthSim = await fetch(`${baseUrl}/api/matches/demo/simulate`, { method: 'POST' });
  assert.equal(noAuthSim.status, 401);

  const fanSim = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${signupData.token}` },
  });
  assert.equal(fanSim.status, 403);

  // Admin bowls 3 balls
  for (let i = 1; i <= 3; i += 1) {
    const res = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminData.token}` },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ball.seq, i);
    assert.equal(body.ball.over, 1);
  }

  // 6) GET /api/matches/demo/balls?since=1 returns balls 2 and 3
  const ballsRes = await fetch(`${baseUrl}/api/matches/demo/balls?since=1`);
  assert.equal(ballsRes.status, 200);
  const ballsData = await ballsRes.json();
  assert.deepEqual(
    ballsData.balls.map((b) => b.seq),
    [2, 3]
  );

  // 7) WS reconnect replays ball 2 & 3, then receives live ball 4 in order
  const wsMsgs = [];
  const ws = new WebSocket(`${wsBaseUrl}/ws?matchId=demo&since=1`);
  ws.on('message', (raw) => wsMsgs.push(JSON.parse(raw.toString())));
  await new Promise((resolve, reject) => {
    ws.on('open', resolve);
    ws.on('error', reject);
  });

  await new Promise((resolve) => {
    const timer = setInterval(() => {
      if (wsMsgs.length >= 2) {
        clearInterval(timer);
        resolve();
      }
    }, 10);
  });

  // Trigger live ball 4
  const sim4 = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminData.token}` },
  });
  assert.equal(sim4.status, 200);

  await new Promise((resolve) => {
    const timer = setInterval(() => {
      if (wsMsgs.length >= 3) {
        clearInterval(timer);
        resolve();
      }
    }, 10);
  });

  assert.deepEqual(
    wsMsgs.map((m) => ({ type: m.type, seq: m.seq })),
    [
      { type: 'ball', seq: 2 },
      { type: 'ball', seq: 3 },
      { type: 'ball', seq: 4 },
    ]
  );
  ws.close();

  // 8) Verify Ball schema TTL index (24h = 86400s) and unique { matchId, seq } index
  const indexes = Ball.schema.indexes();
  const ttlIndex = indexes.find(([fields, opts]) => fields.createdAt === 1 && opts.expireAfterSeconds === 86400);
  const seqIndex = indexes.find(([fields, opts]) => fields.matchId === 1 && fields.seq === 1 && opts.unique === true);
  assert.ok(ttlIndex, 'Ball must have a 24h TTL index on createdAt');
  assert.ok(seqIndex, 'Ball must have a unique index on { matchId, seq }');
});
