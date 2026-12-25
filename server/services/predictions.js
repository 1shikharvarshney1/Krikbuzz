import { Ball } from '../models/Ball.js';
import { Prediction } from '../models/Prediction.js';

export const BUCKETS = ['0-5', '6-10', '11+'];

export function runsToBucket(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export function calculatePredictionPoints(predictedBucket, actualRuns) {
  const actualBucket = runsToBucket(actualRuns);
  const diff = Math.abs(BUCKETS.indexOf(predictedBucket) - BUCKETS.indexOf(actualBucket));
  const points = diff === 0 ? 10 : diff === 1 ? 3 : 0;
  return { points, actualBucket };
}

/**
 * Computes the single next over that has NOT started yet.
 * Accounts for illegal balls (wides/no-balls) already bowled in the current over.
 */
export async function getNextPredictableTarget(match) {
  if (match.matchComplete) {
    return { loop: match.loop + 1, innings: 1, over: 1 };
  }
  if (match.inningsComplete && match.innings === 1) {
    return { loop: match.loop, innings: 2, over: 1 };
  }

  const currentOver = Math.floor(match.legalBalls / 6) + 1; // 1-indexed
  const currentOverStarted = Boolean(
    await Ball.exists({
      matchId: match._id,
      loop: match.loop,
      innings: match.innings,
      over: currentOver,
    })
  );

  if (!currentOverStarted) {
    return { loop: match.loop, innings: match.innings, over: currentOver };
  }

  if (currentOver < match.oversPerInnings) {
    return { loop: match.loop, innings: match.innings, over: currentOver + 1 };
  }

  if (match.innings === 1) {
    return { loop: match.loop, innings: 2, over: 1 };
  }

  return { loop: match.loop + 1, innings: 1, over: 1 };
}

/**
 * Scores all pending predictions for a completed over (or early-ended innings).
 */
export async function scoreOverPredictions({ matchId, loop, innings, over }) {
  const pending = await Prediction.find({
    matchId,
    loop,
    innings,
    over,
    status: 'pending',
  });

  if (pending.length === 0) return null;

  const balls = await Ball.find({ matchId, loop, innings, over }).select('totalRuns').lean();
  const actualRuns = balls.reduce((sum, b) => sum + b.totalRuns, 0);
  const actualBucket = runsToBucket(actualRuns);

  const updates = pending.map((pred) => {
    const { points } = calculatePredictionPoints(pred.bucket, actualRuns);
    pred.status = 'scored';
    pred.points = points;
    pred.actualRuns = actualRuns;
    pred.actualBucket = actualBucket;
    return pred.save();
  });

  await Promise.all(updates);

  return {
    matchId,
    loop,
    innings,
    over,
    actualRuns,
    actualBucket,
    scoredCount: pending.length,
  };
}

export async function getLeaderboard(matchId) {
  const rows = await Prediction.aggregate([
    { $match: { matchId } },
    {
      $group: {
        _id: '$userId',
        userName: { $first: '$userName' },
        points: { $sum: '$points' },
        predictions: { $sum: 1 },
        scored: {
          $sum: { $cond: [{ $eq: ['$status', 'scored'] }, 1, 0] },
        },
        exactHits: {
          $sum: { $cond: [{ $eq: ['$points', 10] }, 1, 0] },
        },
        nearHits: {
          $sum: { $cond: [{ $eq: ['$points', 3] }, 1, 0] },
        },
      },
    },
    { $sort: { points: -1, exactHits: -1, userName: 1 } },
    { $limit: 50 },
  ]);

  return rows.map((row, index) => ({
    rank: index + 1,
    userId: row._id.toString(),
    userName: row.userName,
    points: row.points,
    predictions: row.predictions,
    scored: row.scored,
    exactHits: row.exactHits,
    nearHits: row.nearHits,
  }));
}
