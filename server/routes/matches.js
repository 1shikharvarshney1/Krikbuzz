import { Router } from 'express';
import { requireAdmin, requireAuth } from '../middleware/auth.js';
import { Ball } from '../models/Ball.js';
import { Match } from '../models/Match.js';
import { calcRunRate, formatOvers, getCurrentOver } from '../services/cricket.js';
import { formatBallPayload, stepMatch } from '../services/simulator.js';

function formatMatchSummary(match) {
  return {
    id: match._id,
    title: match.title,
    teamA: match.teamA,
    teamB: match.teamB,
    status: match.status,
    loop: match.loop,
    innings: match.innings,
    oversPerInnings: match.oversPerInnings,
    battingTeam: match.battingTeam,
    bowlingTeam: match.bowlingTeam,
    target: match.target,
    striker: match.striker,
    nonStriker: match.nonStriker,
    bowler: match.bowler,
    runs: match.runs,
    wickets: match.wickets,
    legalBalls: match.legalBalls,
    overs: formatOvers(match.legalBalls),
    runRate: calcRunRate(match.runs, match.legalBalls),
    currentOver: getCurrentOver(match.legalBalls),
    lastSeq: match.lastSeq,
    inningsComplete: match.inningsComplete,
    matchComplete: match.matchComplete,
    result: match.result,
    updatedAt: match.updatedAt,
  };
}

export function createMatchesRouter({ onBall }) {
  const router = Router();

  router.get('/', async (_req, res) => {
    try {
      const matches = await Match.find().sort({ _id: 1 }).lean();
      return res.json({ matches: matches.map(formatMatchSummary) });
    } catch (err) {
      console.error('[matches]', err.message);
      return res.status(500).json({ error: 'Internal server error' });
    }
  });

  router.get('/:id/balls', async (req, res) => {
    try {
      const matchId = req.params.id;
      const rawSince = req.query.since;
      const parsedSince = rawSince === undefined ? 0 : Number(rawSince);
      const since =
        Number.isFinite(parsedSince) && parsedSince >= 0 ? Math.floor(parsedSince) : 0;

      const filter = { matchId, seq: { $gt: since } };

      // Optional filters so a new visitor can fetch only the current innings' balls
      // while keeping the default ?since=<seq> contract unchanged.
      if (req.query.loop !== undefined) {
        const loop = Number(req.query.loop);
        if (Number.isInteger(loop) && loop >= 1) filter.loop = loop;
      }
      if (req.query.innings !== undefined) {
        const innings = Number(req.query.innings);
        if (innings === 1 || innings === 2) filter.innings = innings;
      }

      const balls = await Ball.find(filter)
        .sort({ seq: 1 })
        .lean();

      return res.json({
        balls: balls.map((b) => formatBallPayload(b)),
      });
    } catch (err) {
      console.error('[matches/:id/balls]', err.message);
      return res.status(500).json({ error: 'Internal server error' });
    }
  });

  router.post('/:id/simulate', requireAuth, requireAdmin, async (req, res) => {
    try {
      const matchId = req.params.id;
      const result = await stepMatch(matchId, { onBall });
      if (!result) {
        return res.status(404).json({ error: 'Match not found' });
      }

      return res.json({
        ball: result.ball,
        match: formatMatchSummary(result.match),
      });
    } catch (err) {
      console.error('[matches/:id/simulate]', err.message);
      return res.status(500).json({ error: 'Internal server error' });
    }
  });

  return router;
}
