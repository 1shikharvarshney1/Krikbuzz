import cors from 'cors';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import askRouter from './routes/ask.js';
import authRouter from './routes/auth.js';
import { createChatRouter } from './routes/chat.js';
import healthRouter from './routes/health.js';
import { createMatchesRouter } from './routes/matches.js';
import predictionsRouter from './routes/predictions.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDist = path.resolve(__dirname, '../client/dist');

export function createApp({ onBall, onChat }) {
  const app = express();

  app.use(cors());
  app.use(express.json());

  app.use('/api/health', healthRouter);
  app.use('/api/auth', authRouter);
  app.use('/api/matches', createMatchesRouter({ onBall }));
  app.use('/api/matches/:id', predictionsRouter);
  app.use('/api/matches/:id/chat', createChatRouter({ onChat }));
  app.use('/api/matches/:id/ask', askRouter);

  // Serve built React app in production (Phase b adds client/dist).
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/ws')) {
        return next();
      }
      return res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  app.use((req, res) => {
    res.status(404).json({ error: `Not found: ${req.method} ${req.path}` });
  });

  return app;
}
