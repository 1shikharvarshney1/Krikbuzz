import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { Match } from '../models/Match.js';
import { Prediction } from '../models/Prediction.js';
import {
  BUCKETS,
  getLeaderboard,
  getNextPredictableTarget,
} from '../services/predictions.js';

const router = Router({ mergeParams: true });

router.get('/leaderboard', async (req, res) => {
  try {
    const matchId = req.params.id;
    const leaderboard = await getLeaderboard(matchId);
    return res.json({ leaderboard });
  } catch (err) {
    console.error('[leaderboard]', err.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// Helper endpoint for the UI to show the active predictable over and user's picks.
router.get('/predictions', requireAuth, async (req, res) => {
  try {
    const matchId = req.params.id;
    const match = await Match.findById(matchId).lean();
    if (!match) {
      return res.status(404).json({ error: 'Match not found' });
    }

    const nextTarget = await getNextPredictableTarget(match);
    const mine = await Prediction.find({
      matchId,
      userId: req.user.id,
    })
      .sort({ createdAt: -1 })
      .limit(20)
      .lean();

    return res.json({
      nextTarget,
      predictions: mine.map((p) => ({
        id: p._id.toString(),
        loop: p.loop,
        innings: p.innings,
        over: p.over,
        bucket: p.bucket,
        status: p.status,
        points: p.points,
        actualRuns: p.actualRuns,
        actualBucket: p.actualBucket,
      })),
    });
  } catch (err) {
    console.error('[predictions GET]', err.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/predictions', requireAuth, async (req, res) => {
  try {
    const matchId = req.params.id;
    const innings = Number(req.body?.innings);
    const over = Number(req.body?.over);
    const bucket = String(req.body?.bucket || '').trim();

    if (![1, 2].includes(innings)) {
      return res.status(400).json({ error: 'innings must be 1 or 2' });
    }
    if (!Number.isInteger(over) || over < 1) {
      return res.status(400).json({ error: 'over must be a positive 1-indexed integer' });
    }
    if (!BUCKETS.includes(bucket)) {
      return res.status(400).json({ error: 'bucket must be "0-5", "6-10", or "11+"' });
    }

    const match = await Match.findById(matchId).lean();
    if (!match) {
      return res.status(404).json({ error: 'Match not found' });
    }
    if (over > match.oversPerInnings) {
      return res.status(400).json({ error: `over cannot exceed ${match.oversPerInnings}` });
    }

    const nextTarget = await getNextPredictableTarget(match);
    if (innings !== nextTarget.innings || over !== nextTarget.over) {
      return res.status(400).json({
        error: `Predictions are only open for Innings ${nextTarget.innings}, Over ${nextTarget.over}.`,
        nextTarget,
      });
    }

    const prediction = await Prediction.create({
      matchId,
      loop: nextTarget.loop,
      innings: nextTarget.innings,
      over: nextTarget.over,
      userId: req.user.id,
      userName: req.user.name,
      bucket,
    });

    return res.status(201).json({
      prediction: {
        id: prediction._id.toString(),
        matchId: prediction.matchId,
        loop: prediction.loop,
        innings: prediction.innings,
        over: prediction.over,
        bucket: prediction.bucket,
        status: prediction.status,
        points: prediction.points,
      },
    });
  } catch (err) {
    if (err?.code === 11000) {
      return res.status(409).json({
        error: 'You already predicted this over.',
      });
    }
    console.error('[predictions POST]', err.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
