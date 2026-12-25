import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { WebSocket } from 'ws';
import { createApp } from '../server/app.js';
import { config } from '../server/config.js';
import { connectDB, disconnectDB, seedAdmin } from '../server/db.js';
import { ChatMessage } from '../server/models/ChatMessage.js';
import { Prediction } from '../server/models/Prediction.js';
import { checkWordListModeration } from '../server/services/ai.js';
import {
  calculatePredictionPoints,
  runsToBucket,
  scoreOverPredictions,
} from '../server/services/predictions.js';
import { ensureDemoMatch, loadMissedBalls, stepMatch } from '../server/services/simulator.js';
import { createWsHub } from '../server/services/wsHub.js';

test('prediction buckets and scoring (10 exact, 3 adjacent, 0 far)', () => {
  assert.equal(runsToBucket(0), '0-5');
  assert.equal(runsToBucket(5), '0-5');
  assert.equal(runsToBucket(6), '6-10');
  assert.equal(runsToBucket(10), '6-10');
  assert.equal(runsToBucket(11), '11+');

  assert.deepEqual(calculatePredictionPoints('0-5', 4), { points: 10, actualBucket: '0-5' });
  assert.deepEqual(calculatePredictionPoints('0-5', 8), { points: 3, actualBucket: '6-10' });
  assert.deepEqual(calculatePredictionPoints('0-5', 14), { points: 0, actualBucket: '11+' });
  assert.deepEqual(calculatePredictionPoints('6-10', 12), { points: 3, actualBucket: '11+' });
  assert.deepEqual(calculatePredictionPoints('11+', 2), { points: 0, actualBucket: '0-5' });
});

test('word-list moderation blocks English/Hinglish abuse and allows cricket banter', () => {
  assert.equal(checkWordListModeration('Kya shot tha yaar! Six!').allowed, true);
  assert.equal(checkWordListModeration('Bhai bowling mast hai').allowed, true);
  assert.equal(checkWordListModeration('You are such an idiot').allowed, false);
  assert.equal(checkWordListModeration('arrey chutiya bowler').allowed, false);
});

let mongod;
let server;
let wsHub;
let baseUrl;
let wsBaseUrl;

test.before(async () => {
  config.adminEmail = 'admin@phaseb.local';
  config.adminPassword = 'AdminPassword123!';
  config.jwtSecret = 'phase-b-secret-key';

  if (process.env.TEST_MONGODB_URI) {
    await connectDB(process.env.TEST_MONGODB_URI);
  } else {
    mongod = await MongoMemoryServer.create();
    await connectDB(mongod.getUri());
  }

  await seedAdmin();
  await ensureDemoMatch();

  const onBall = (matchId, ballPayload, context) => {
    wsHub.broadcast(matchId, ballPayload);
    if (context?.overEnded || context?.inningsComplete) {
      scoreOverPredictions({
        matchId,
        loop: ballPayload.loop,
        innings: ballPayload.innings,
        over: ballPayload.over,
      }).catch(() => {});
    }
  };
  const onChat = (matchId, chatPayload) => wsHub.broadcast(matchId, chatPayload);

  const app = createApp({ onBall, onChat });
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

test('predictions lock once over starts (including after a wide), unique index, scoring, and leaderboard', async () => {
  // Sign up two fans
  const signup = async (email, name) => {
    const res = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'Password123!', name }),
    });
    assert.equal(res.status, 201);
    return res.json();
  };

  const fan1 = await signup('fan1@phaseb.local', 'Fan One');
  const fan2 = await signup('fan2@phaseb.local', 'Fan Two');

  // Unauthenticated prediction rejected
  const unauth = await fetch(`${baseUrl}/api/matches/demo/predictions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ innings: 1, over: 1, bucket: '0-5' }),
  });
  assert.equal(unauth.status, 401);

  // Before any ball in over 1: over 2 is too far ahead -> 400
  const tooEarly = await fetch(`${baseUrl}/api/matches/demo/predictions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${fan1.token}`,
    },
    body: JSON.stringify({ innings: 1, over: 2, bucket: '6-10' }),
  });
  assert.equal(tooEarly.status, 400);

  // Fan 1 predicts over 1 = "6-10" -> 201
  const ok1 = await fetch(`${baseUrl}/api/matches/demo/predictions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${fan1.token}`,
    },
    body: JSON.stringify({ innings: 1, over: 1, bucket: '6-10' }),
  });
  assert.equal(ok1.status, 201);

  // Duplicate prediction for same over -> 409
  const dup = await fetch(`${baseUrl}/api/matches/demo/predictions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${fan1.token}`,
    },
    body: JSON.stringify({ innings: 1, over: 1, bucket: '0-5' }),
  });
  assert.equal(dup.status, 409);

  // Bowl 1st ball of over 1 (dot ball)
  await stepMatch('demo', {
    outcome: { runsOffBat: 0, extraType: 'none', extras: 0, isWicket: false },
  });

  // Now over 1 HAS started -> Fan 2 MUST be rejected (400)
  const lateOver1 = await fetch(`${baseUrl}/api/matches/demo/predictions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${fan2.token}`,
    },
    body: JSON.stringify({ innings: 1, over: 1, bucket: '0-5' }),
  });
  assert.equal(lateOver1.status, 400);

  // Fan 2 predicts over 2 = "0-5" -> 201
  const fan2Ov2 = await fetch(`${baseUrl}/api/matches/demo/predictions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${fan2.token}`,
    },
    body: JSON.stringify({ innings: 1, over: 2, bucket: '0-5' }),
  });
  assert.equal(fan2Ov2.status, 201);

  // Finish over 1 with 5 more balls totaling 8 runs (so 6-10 bucket = exact 10 pts for Fan 1)
  for (const r of [4, 2, 1, 1, 0]) {
    await stepMatch('demo', {
      outcome: { runsOffBat: r, extraType: 'none', extras: 0, isWicket: false },
    });
  }
  await scoreOverPredictions({ matchId: 'demo', loop: 1, innings: 1, over: 1 });

  // Bowl a WIDE as the very first delivery of over 2 (legalBalls is still 6, but over 2 started!)
  await stepMatch('demo', {
    outcome: { runsOffBat: 0, extraType: 'wide', extras: 1, isWicket: false },
  });

  const lateAfterWide = await fetch(`${baseUrl}/api/matches/demo/predictions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${fan1.token}`,
    },
    body: JSON.stringify({ innings: 1, over: 2, bucket: '11+' }),
  });
  assert.equal(lateAfterWide.status, 400);

  // Verify Prediction unique index includes loop
  const uniqueIdx = Prediction.schema
    .indexes()
    .find(
      ([fields, opts]) =>
        fields.matchId === 1 &&
        fields.loop === 1 &&
        fields.innings === 1 &&
        fields.over === 1 &&
        fields.userId === 1 &&
        opts.unique === true
    );
  assert.ok(uniqueIdx, 'Prediction unique index must include loop');

  // Verify public leaderboard shows Fan One on top with 10 points
  const lbRes = await fetch(`${baseUrl}/api/matches/demo/leaderboard`);
  assert.equal(lbRes.status, 200);
  const lbData = await lbRes.json();
  assert.equal(lbData.leaderboard[0].userName, 'Fan One');
  assert.equal(lbData.leaderboard[0].points, 10);

  // Verify optional innings/loop filter on balls endpoint works
  const filtered = await fetch(`${baseUrl}/api/matches/demo/balls?since=0&loop=1&innings=1`);
  assert.equal(filtered.status, 200);
  const filteredData = await filtered.json();
  assert.equal(filteredData.balls.length, 7);
});

test('chat requires auth, blocks abuse with 422 before saving/broadcasting, and enforces 5/10s (429)', async () => {
  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'fan1@phaseb.local', password: 'Password123!' }),
  });
  const { token } = await loginRes.json();

  // Connect WS listener
  const chatEvents = [];
  const ws = new WebSocket(`${wsBaseUrl}/ws?matchId=demo&since=99999`);
  await new Promise((resolve) => ws.on('open', resolve));
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.type === 'chat') chatEvents.push(msg);
  });

  // Unauth chat -> 401
  const noAuth = await fetch(`${baseUrl}/api/matches/demo/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'hello' }),
  });
  assert.equal(noAuth.status, 401);

  // Abuse blocked with 422 BEFORE saving or broadcasting
  const badRes = await fetch(`${baseUrl}/api/matches/demo/chat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ text: 'kya bakwas chutiya bowling' }),
  });
  assert.equal(badRes.status, 422);
  assert.equal(await ChatMessage.countDocuments({ matchId: 'demo' }), 0);

  // Remaining 4 requests within 10s succeed (1 blocked counted + 4 ok = 5 total hits)
  for (let i = 1; i <= 4; i += 1) {
    const okRes = await fetch(`${baseUrl}/api/matches/demo/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ text: `Kya shot bhai #${i}` }),
    });
    assert.equal(okRes.status, 201);
  }

  // 6th message within 10s -> 429
  const limitedRes = await fetch(`${baseUrl}/api/matches/demo/chat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ text: 'One too many!' }),
  });
  assert.equal(limitedRes.status, 429);
  assert.ok(limitedRes.headers.get('retry-after'));

  // Wait for WS broadcast
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(chatEvents.length, 4);
  assert.equal(chatEvents[0].text, 'Kya shot bhai #1');

  ws.close();
});
