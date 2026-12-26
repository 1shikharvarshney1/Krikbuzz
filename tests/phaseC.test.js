import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createApp } from '../server/app.js';
import { config } from '../server/config.js';
import { connectDB, disconnectDB, seedAdmin } from '../server/db.js';
import {
  fillCommentaryPlaceholders,
  generateBallCommentary,
  hasOnlyKnownNumbers,
  isValidCachedTemplate,
  moderateChatMessage,
  phraseMatchAnswer,
  resetAiCachesForTest,
} from '../server/services/ai.js';
import { ensureDemoMatch, stepMatch } from '../server/services/simulator.js';
import {
  buildDeterministicAnswer,
  buildMatchFacts,
  checkUnanswerableQuestion,
} from '../server/services/stats.js';

test('commentary cache enforces {batter}/{bowler} placeholders and blocks digits', () => {
  assert.equal(isValidCachedTemplate('{batter} drives {bowler} cleanly through cover!'), true);
  assert.equal(isValidCachedTemplate('Aarav drives Karthik for four!'), false); // missing placeholders
  assert.equal(isValidCachedTemplate('{batter} hits {bowler} 90 meters!'), false); // contains digit
  assert.equal(
    fillCommentaryPlaceholders('{batter} smashes {bowler}!', {
      batter: 'Rohan Kulkarni',
      bowler: 'Tarun Venkat',
    }),
    'Rohan Kulkarni smashes Tarun Venkat!'
  );
});

test('hasOnlyKnownNumbers catches hallucinated numbers', () => {
  const factsJson = JSON.stringify({ runs: 18, wickets: 2, runRate: 9.0 });
  assert.equal(hasOnlyKnownNumbers('The score is 18 for 2 wickets (RR 9).', factsJson), true);
  assert.equal(hasOnlyKnownNumbers('The score is 18 with a 42 run partnership.', factsJson), false);
});

test('Groq requests use reasoning_effort=low and fall back cleanly on 429/error/empty', async () => {
  resetAiCachesForTest();
  const originalFetch = global.fetch;
  const originalKey = config.groqApiKey;
  const originalModel = config.groqModel;

  config.groqApiKey = 'test-key';
  config.groqModel = 'openai/gpt-oss-20b';

  const seenBodies = [];

  try {
    // 1) Commentary caches placeholder template and sends low reasoning_effort
    global.fetch = async (_url, opts) => {
      seenBodies.push(JSON.parse(opts.body));
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Cracking drive by {batter} off {bowler}!' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const c1 = await generateBallCommentary({
      batter: 'Aarav Patel',
      bowler: 'Karthik Subramanian',
      runsOffBat: 4,
      extraType: 'none',
      isWicket: false,
    });
    assert.equal(c1.source, 'groq');
    assert.equal(c1.commentary, 'Cracking drive by Aarav Patel off Karthik Subramanian!');
    assert.equal(seenBodies[0].model, 'openai/gpt-oss-20b');
    assert.equal(seenBodies[0].reasoning_effort, 'low');
    assert.ok(seenBodies[0].max_completion_tokens >= 256);

    // Second ball with different players reuses cache with swapped names (0 extra Groq calls!)
    const c2 = await generateBallCommentary({
      batter: 'Kabir Nair',
      bowler: 'Ashok Natarajan',
      runsOffBat: 4,
      extraType: 'none',
      isWicket: false,
    });
    assert.equal(c2.source, 'cache');
    assert.equal(c2.commentary, 'Cracking drive by Kabir Nair off Ashok Natarajan!');
    assert.equal(seenBodies.length, 1);

    // 2) Ask falls back when Groq invents a number
    global.fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Top scorer has 999 runs!' } }],
        }),
        { status: 200 }
      );
    const hallucinationFallback = await phraseMatchAnswer({
      question: 'who is the top scorer?',
      facts: { topScorers: [{ name: 'Aarav Patel', runs: 10 }] },
      deterministicAnswer: 'Aarav Patel is the top scorer with 10 runs.',
    });
    assert.equal(hallucinationFallback.source, 'fallback:invented_number');
    assert.equal(hallucinationFallback.answer, 'Aarav Patel is the top scorer with 10 runs.');

    // 3) Empty content reply falls back cleanly
    global.fetch = async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: '   ' } }] }), { status: 200 });
    const emptyFallback = await phraseMatchAnswer({
      question: 'who is the top scorer?',
      facts: { topScorers: [] },
      deterministicAnswer: 'No runs scored yet.',
    });
    assert.equal(emptyFallback.source, 'fallback:empty_reply');
    assert.equal(emptyFallback.answer, 'No runs scored yet.');

    // 4) 429 triggers cooldown and falls back cleanly for moderation & ask
    global.fetch = async () => new Response('rate limit', { status: 429 });
    const mod = await moderateChatMessage('Kya shot tha yaar!');
    assert.equal(mod.allowed, true);
    assert.match(mod.source, /wordlist_fallback/);
  } finally {
    global.fetch = originalFetch;
    config.groqApiKey = originalKey;
    config.groqModel = originalModel;
    resetAiCachesForTest();
  }
});

let mongod;
let server;
let baseUrl;

test.before(async () => {
  config.adminEmail = 'admin@phasec.local';
  config.adminPassword = 'AdminPassword123!';
  config.jwtSecret = 'phase-c-secret';
  config.groqApiKey = ''; // Force offline fallback during contract test.

  if (process.env.TEST_MONGODB_URI) {
    await connectDB(process.env.TEST_MONGODB_URI);
  } else {
    mongod = await MongoMemoryServer.create();
    await connectDB(mongod.getUri());
  }

  await seedAdmin();
  await ensureDemoMatch();

  const app = createApp({});
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

test.after(async () => {
  await new Promise((resolve) => server?.close(resolve));
  await disconnectDB();
  await mongod?.stop();
});

test('POST /api/matches/demo/ask handles the 4 required questions accurately', async () => {
  const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'askfan@phasec.local',
      password: 'Password123!',
      name: 'Ask Fan',
    }),
  });
  const { token } = await signupRes.json();

  // Bowl 3 deterministic balls: 6, 4, WICKET
  await stepMatch('demo', { outcome: { runsOffBat: 6, extraType: 'none', extras: 0, isWicket: false } });
  await stepMatch('demo', { outcome: { runsOffBat: 4, extraType: 'none', extras: 0, isWicket: false } });
  await stepMatch('demo', {
    outcome: { runsOffBat: 0, extraType: 'none', extras: 0, isWicket: true, wicketType: 'bowled' },
  });

  // Unauthenticated -> 401
  const noAuth = await fetch(`${baseUrl}/api/matches/demo/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: 'who is the top scorer?' }),
  });
  assert.equal(noAuth.status, 401);

  const ask = async (question) => {
    const res = await fetch(`${baseUrl}/api/matches/demo/ask`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ question }),
    });
    assert.equal(res.status, 200);
    return res.json();
  };

  // 1) Top scorer
  const q1 = await ask('who is the top scorer?');
  assert.match(q1.answer, /Aarav Patel/);
  assert.match(q1.answer, /10/);

  // 2) Wickets fallen
  const q2 = await ask('how many wickets have fallen?');
  assert.match(q2.answer, /\b1 wicket\b/i);

  // 3) Prediction refusal
  const q3 = await ask('who will win?');
  assert.match(q3.answer, /can't predict|cannot predict/i);

  // 4) Unstored data refusal
  const q4 = await ask("what is the captain's age?");
  assert.match(q4.answer, /don't have that information/i);

  // Also sanity-check pure helpers directly
  assert.equal(checkUnanswerableQuestion('who will win?').refused, true);
  assert.equal(
    buildDeterministicAnswer('run rate?', buildMatchFacts({
      _id: 'demo',
      title: 'T',
      teamA: 'A',
      teamB: 'B',
      loop: 1,
      innings: 1,
      oversPerInnings: 20,
      battingTeam: 'A',
      bowlingTeam: 'B',
      runs: 10,
      wickets: 1,
      legalBalls: 3,
      target: null,
      striker: 'X',
      nonStriker: 'Y',
      bowler: 'Z',
    }, [{ loop: 1, innings: 1, batter: 'X', bowler: 'Z', runsOffBat: 10, extraType: 'none', extras: 0, totalRuns: 10, isLegal: true, isWicket: false, over: 1 }])),
    'A\'s current run rate is 20 (10/1 in 0.3 overs).'
  );
});
