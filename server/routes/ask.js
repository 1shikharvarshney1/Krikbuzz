import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { Ball } from '../models/Ball.js';
import { Match } from '../models/Match.js';
import { phraseMatchAnswer } from '../services/ai.js';
import {
  buildDeterministicAnswer,
  buildMatchFacts,
  checkUnanswerableQuestion,
} from '../services/stats.js';

const router = Router({ mergeParams: true });

router.post('/', requireAuth, async (req, res) => {
  try {
    const matchId = req.params.id;
    const question = String(req.body?.question || '').trim();

    if (!question) {
      return res.status(400).json({ error: 'question is required' });
    }
    if (question.length > 300) {
      return res.status(400).json({ error: 'question must be 300 characters or fewer' });
    }

    const match = await Match.findById(matchId).lean();
    if (!match) {
      return res.status(404).json({ error: 'Match not found' });
    }

    // Refuse predictions and unstored facts deterministically in code before calling AI.
    const refusal = checkUnanswerableQuestion(question);
    if (refusal.refused) {
      return res.json({ answer: refusal.reason });
    }

    const balls = await Ball.find({ matchId, loop: match.loop }).sort({ seq: 1 }).lean();
    const facts = buildMatchFacts(match, balls);
    const deterministicAnswer = buildDeterministicAnswer(question, facts);

    const { answer } = await phraseMatchAnswer({
      question,
      facts,
      deterministicAnswer,
    });

    return res.json({ answer });
  } catch (err) {
    console.error('[ask POST]', err.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
