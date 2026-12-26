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
  buildTemplateCommentary,
  getTemplatePoolForBall,
  resetTemplateRotationForTest,
} from '../server/services/cricket.js';
import {
  buildDeterministicAnswer,
  buildMatchFacts,
  checkUnanswerableQuestion,
} from '../server/services/stats.js';

test('every outcome has at least 4 accurate rotating template lines with no invented details', () => {
  resetTemplateRotationForTest();
  const outcomes = [
    { batter: 'BatterA', bowler: 'BowlerB', runsOffBat: 0, extraType: 'none', extras: 0, totalRuns: 0, isWicket: false },
    { batter: 'BatterA', bowler: 'BowlerB', runsOffBat: 1, extraType: 'none', extras: 0, totalRuns: 1, isWicket: false },
    { batter: 'BatterA', bowler: 'BowlerB', runsOffBat: 2, extraType: 'none', extras: 0, totalRuns: 2, isWicket: false },
    { batter: 'BatterA', bowler: 'BowlerB', runsOffBat: 3, extraType: 'none', extras: 0, totalRuns: 3, isWicket: false },
    { batter: 'BatterA', bowler: 'BowlerB', runsOffBat: 4, extraType: 'none', extras: 0, totalRuns: 4, isWicket: false },
    { batter: 'BatterA', bowler: 'BowlerB', runsOffBat: 6, extraType: 'none', extras: 0, totalRuns: 6, isWicket: false },
    { batter: 'BatterA', bowler: 'BowlerB', runsOffBat: 0, extraType: 'wide', extras: 1, totalRuns: 1, isWicket: false },
    { batter: 'BatterA', bowler: 'BowlerB', runsOffBat: 0, extraType: 'noball', extras: 1, totalRuns: 1, isWicket: false },
    { batter: 'BatterA', bowler: 'BowlerB', runsOffBat: 4, extraType: 'noball', extras: 1, totalRuns: 5, isWicket: false },
    { batter: 'BatterA', bowler: 'BowlerB', runsOffBat: 0, extraType: 'bye', extras: 1, totalRuns: 1, isWicket: false },
    { batter: 'BatterA', bowler: 'BowlerB', runsOffBat: 0, extraType: 'legbye', extras: 1, totalRuns: 1, isWicket: false },
    { batter: 'BatterA', bowler: 'BowlerB', runsOffBat: 0, extraType: 'none', extras: 0, totalRuns: 0, isWicket: true, wicketType: 'bowled' },
    { batter: 'BatterA', bowler: 'BowlerB', runsOffBat: 0, extraType: 'none', extras: 0, totalRuns: 0, isWicket: true, wicketType: 'caught' },
    { batter: 'BatterA', bowler: 'BowlerB', runsOffBat: 0, extraType: 'none', extras: 0, totalRuns: 0, isWicket: true, wicketType: 'lbw' },
    { batter: 'BatterA', bowler: 'BowlerB', runsOffBat: 0, extraType: 'none', extras: 0, totalRuns: 0, isWicket: true, wicketType: 'run out' },
  ];

  for (const ball of outcomes) {
    const rawPool = getTemplatePoolForBall(ball);
    assert.ok(rawPool.length >= 4, `Expected >= 4 lines for ${JSON.stringify(ball)}`);
    assert.equal(new Set(rawPool).size, rawPool.length, 'Template lines must be unique');

    for (const tpl of rawPool) {
      assert.equal(
        isValidCachedTemplate(tpl, ball),
        true,
        `Template failed strict validator: "${tpl}" for ${JSON.stringify(ball)}`
      );
    }

    const rotated = [];
    for (let i = 0; i < 6; i += 1) {
      rotated.push(buildTemplateCommentary(ball));
    }
    for (let i = 1; i < rotated.length; i += 1) {
      assert.notEqual(rotated[i], rotated[i - 1], `Repeated line back-to-back: "${rotated[i]}"`);
    }
  }
});

test('commentary cache enforces {batter}/{bowler} placeholders, blocks digits, invented details, and contradictions', () => {
  const singleBall = { runsOffBat: 1, extraType: 'none', extras: 0, totalRuns: 1, isWicket: false };
  const fourBall = { runsOffBat: 4, extraType: 'none', extras: 0, totalRuns: 4, isWicket: false };
  const noBallZeroBat = { runsOffBat: 0, extraType: 'noball', extras: 1, totalRuns: 1, isWicket: false };

  // Valid strict outcome-only lines
  assert.equal(isValidCachedTemplate('{batter} takes a single off {bowler}.', singleBall), true);
  assert.equal(isValidCachedTemplate('{batter} hits a boundary off {bowler}!', fourBall), true);
  assert.equal(
    isValidCachedTemplate('No-ball from {bowler} to {batter}, an extra run is added.', noBallZeroBat),
    true
  );

  // Missing placeholders or digits
  assert.equal(isValidCachedTemplate('Aarav hits a boundary off Karthik!', fourBall), false);
  assert.equal(isValidCachedTemplate('{batter} hits {bowler} 90 meters!', fourBall), false);

  // Exact real bad lines reported from live testing:
  assert.equal(isValidCachedTemplate('{batter} nudges a single to the boundary off {bowler}.', singleBall), false);
  assert.equal(isValidCachedTemplate('{batter} nudges a single to the boundary off {bowler}.', fourBall), false);
  assert.equal(isValidCachedTemplate('{batter} whistles over square leg off {bowler}!', fourBall), false);
  assert.equal(isValidCachedTemplate('No-ball from {bowler} to {batter}, no runs to be scored.', noBallZeroBat), false);

  // Other invented details rejected
  assert.equal(isValidCachedTemplate('{batter} scores off a free hit from {bowler}.', noBallZeroBat), false);
  assert.equal(isValidCachedTemplate('{bowler} bowls a fast yorker to {batter}.', singleBall), false);
  assert.equal(isValidCachedTemplate('{batter} drives {bowler} through cover!', fourBall), false);

  assert.equal(
    fillCommentaryPlaceholders('{batter} takes a single off {bowler}.', {
      batter: 'Rohan Kulkarni',
      bowler: 'Tarun Venkat',
    }),
    'Rohan Kulkarni takes a single off Tarun Venkat.'
  );
});

test('commentary pool caches up to 5 valid lines and rotates without repeating back-to-back', async () => {
  resetAiCachesForTest();
  const originalFetch = global.fetch;
  const originalKey = config.groqApiKey;
  config.groqApiKey = 'test-key';

  let fetchCount = 0;
  try {
    global.fetch = async () => {
      fetchCount += 1;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify([
                  '{batter} nudges a single to the boundary off {bowler}.', // bad: shot type + boundary on 1
                  '{batter} whistles over square leg off {bowler}!', // bad: invented position
                  '{batter} takes a single off {bowler}.', // valid 1
                  '{batter} rotates the scoreboard with a single off {bowler}.', // valid 2
                  '{batter} adds a single against {bowler}.', // valid 3
                  '{batter} grabs one run from {bowler}.', // valid 4
                  '{batter} picks up a single facing {bowler}.', // valid 5
                  '{batter} extra sixth line off {bowler}.', // ignored (cap is 5)
                ]),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const ball = {
      batter: 'BatterA',
      bowler: 'BowlerB',
      runsOffBat: 1,
      extraType: 'none',
      extras: 0,
      totalRuns: 1,
      isWicket: false,
    };

    const outputs = [];
    for (let i = 0; i < 6; i += 1) {
      const res = await generateBallCommentary(ball);
      outputs.push(res.commentary);
    }

    assert.equal(fetchCount, 1); // Only 1 Groq call for the whole pool!
    // Never repeats the same line twice in a row
    for (let i = 1; i < outputs.length; i += 1) {
      assert.notEqual(outputs[i], outputs[i - 1]);
    }
    // Rotates cleanly back to line 1 on the 6th call (pool capped at 5)
    assert.equal(outputs[5], outputs[0]);
    // Bad lines never appeared
    for (const line of outputs) {
      assert.doesNotMatch(line, /boundary|square leg|nudges|whistles/i);
    }
  } finally {
    global.fetch = originalFetch;
    config.groqApiKey = originalKey;
    resetAiCachesForTest();
  }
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
          choices: [{ message: { content: JSON.stringify(['Boundary scored by {batter} off {bowler}!']) } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const c1 = await generateBallCommentary({
      batter: 'Aarav Patel',
      bowler: 'Karthik Subramanian',
      runsOffBat: 4,
      extraType: 'none',
      extras: 0,
      totalRuns: 4,
      isWicket: false,
    });
    assert.equal(c1.source, 'groq');
    assert.equal(c1.commentary, 'Boundary scored by Aarav Patel off Karthik Subramanian!');
    assert.equal(seenBodies[0].model, 'openai/gpt-oss-20b');
    assert.equal(seenBodies[0].reasoning_effort, 'low');
    assert.ok(seenBodies[0].max_completion_tokens >= 256);

    // Second ball with different players reuses cache with swapped names (0 extra Groq calls!)
    // and rotates to a DIFFERENT line than c1 (topped up with accurate templates).
    const c2 = await generateBallCommentary({
      batter: 'Kabir Nair',
      bowler: 'Ashok Natarajan',
      runsOffBat: 4,
      extraType: 'none',
      extras: 0,
      totalRuns: 4,
      isWicket: false,
    });
    assert.equal(c2.source, 'cache');
    assert.match(c2.commentary, /Kabir Nair/);
    assert.match(c2.commentary, /Ashok Natarajan/);
    assert.notEqual(c2.commentary, c1.commentary);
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
