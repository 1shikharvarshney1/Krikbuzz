import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rateLimit.js';
import { ChatMessage } from '../models/ChatMessage.js';
import { Match } from '../models/Match.js';
import { moderateChatMessage } from '../services/ai.js';

export function createChatRouter({ onChat }) {
  const router = Router({ mergeParams: true });
  const chatRateLimit = createRateLimiter({ maxRequests: 5, windowMs: 10000 });

  router.get('/', async (req, res) => {
    try {
      const matchId = req.params.id;
      const messages = await ChatMessage.find({ matchId })
        .sort({ createdAt: -1 })
        .limit(50)
        .lean();

      return res.json({
        messages: messages.reverse().map((m) => ({
          id: m._id.toString(),
          matchId: m.matchId,
          userId: m.userId.toString(),
          userName: m.userName,
          text: m.text,
          createdAt: m.createdAt,
        })),
      });
    } catch (err) {
      console.error('[chat GET]', err.message);
      return res.status(500).json({ error: 'Internal server error' });
    }
  });

  router.post('/', requireAuth, chatRateLimit, async (req, res) => {
    try {
      const matchId = req.params.id;
      const text = String(req.body?.text || '').trim();

      if (!text) {
        return res.status(400).json({ error: 'Message text is required' });
      }
      if (text.length > 300) {
        return res.status(400).json({ error: 'Message must be 300 characters or fewer' });
      }

      const matchExists = await Match.exists({ _id: matchId });
      if (!matchExists) {
        return res.status(404).json({ error: 'Match not found' });
      }

      // Moderate BEFORE saving to DB or broadcasting over WebSocket.
      const moderation = await moderateChatMessage(text);
      if (!moderation.allowed) {
        return res.status(422).json({
          error: moderation.reason || 'Message blocked by moderation',
        });
      }

      const saved = await ChatMessage.create({
        matchId,
        userId: req.user.id,
        userName: req.user.name,
        text,
      });

      const payload = {
        type: 'chat',
        id: saved._id.toString(),
        matchId: saved.matchId,
        userId: saved.userId.toString(),
        userName: saved.userName,
        text: saved.text,
        createdAt: saved.createdAt,
      };

      onChat?.(matchId, payload);

      return res.status(201).json({ message: payload });
    } catch (err) {
      console.error('[chat POST]', err.message);
      return res.status(500).json({ error: 'Internal server error' });
    }
  });

  return router;
}
