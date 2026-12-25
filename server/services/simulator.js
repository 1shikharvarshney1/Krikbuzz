import { Ball } from '../models/Ball.js';
import { Match } from '../models/Match.js';
import {
  applyBallToState,
  createInitialMatchData,
  generateBallOutcome,
  prepareNextPhaseIfNeeded,
} from './cricket.js';

// Serialize steps per match so timer + admin /simulate never collide on seq.
const locks = new Map();

async function withMatchLock(matchId, fn) {
  const previous = locks.get(matchId) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  locks.set(matchId, previous.then(() => current));

  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (locks.get(matchId) === current) {
      locks.delete(matchId);
    }
  }
}

export function formatBallPayload(ballDoc) {
  const obj = ballDoc.toObject ? ballDoc.toObject() : ballDoc;
  return {
    type: 'ball',
    id: obj._id?.toString(),
    matchId: obj.matchId,
    seq: obj.seq,
    loop: obj.loop,
    innings: obj.innings,
    over: obj.over,
    ballInOver: obj.ballInOver,
    batter: obj.batter,
    nonStriker: obj.nonStriker,
    bowler: obj.bowler,
    runsOffBat: obj.runsOffBat,
    extraType: obj.extraType,
    extras: obj.extras,
    totalRuns: obj.totalRuns,
    isLegal: obj.isLegal,
    isWicket: obj.isWicket,
    wicketType: obj.wicketType,
    dismissedPlayer: obj.dismissedPlayer,
    commentary: obj.commentary,
    score: obj.score,
    inningsComplete: obj.inningsComplete,
    matchComplete: obj.matchComplete,
    createdAt: obj.createdAt,
  };
}

export async function ensureDemoMatch() {
  const existing = await Match.findById('demo');
  if (existing) return existing;
  return Match.create(createInitialMatchData('demo', 20));
}

export async function loadMissedBalls(matchId, since = 0) {
  const docs = await Ball.find({ matchId, seq: { $gt: since } })
    .sort({ seq: 1 })
    .lean();
  return docs.map((d) => {
    const payload = formatBallPayload(d);
    delete payload.type;
    return payload;
  });
}

export async function stepMatch(matchId, { onBall, outcome } = {}) {
  return withMatchLock(matchId, async () => {
    let match = await Match.findById(matchId).lean();
    if (!match) {
      if (matchId === 'demo') {
        await ensureDemoMatch();
        match = await Match.findById('demo').lean();
      } else {
        return null;
      }
    }

    // Transition immediately if the previous ball ended an innings or the match.
    const transition = prepareNextPhaseIfNeeded(match);
    const workingMatch = transition ? { ...match, ...transition } : match;

    const chosenOutcome = outcome || generateBallOutcome();
    const { ballData, nextState, overEnded, inningsComplete, matchComplete } =
      applyBallToState(workingMatch, chosenOutcome);

    // Combine transition fields + post-ball fields and atomically bump lastSeq.
    const fieldsToSet = {
      ...(transition || {}),
      ...nextState,
    };

    const updatedMatch = await Match.findOneAndUpdate(
      { _id: matchId },
      { $inc: { lastSeq: 1 }, $set: fieldsToSet },
      { new: true }
    ).lean();

    const seq = updatedMatch.lastSeq;
    const ballDoc = await Ball.create({
      ...ballData,
      seq,
    });

    const ballPayload = formatBallPayload(ballDoc);

    if (onBall) {
      onBall(matchId, ballPayload, {
        match: updatedMatch,
        overEnded,
        inningsComplete,
        matchComplete,
      });
    }

    return { ball: ballPayload, match: updatedMatch, overEnded, inningsComplete, matchComplete };
  });
}

export function startDemoSimulator({ intervalMs, onBall }) {
  // Never pause more than 3 seconds between balls.
  const safeInterval = Math.min(Math.max(Number(intervalMs) || 2500, 200), 3000);
  let timer = null;
  let stopped = false;

  async function tick() {
    if (stopped) return;
    try {
      await stepMatch('demo', { onBall });
    } catch (err) {
      console.error('[simulator] Error on tick:', err.message);
    }
  }

  timer = setInterval(tick, safeInterval);
  timer.unref?.();

  return {
    intervalMs: safeInterval,
    tickNow: tick,
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
