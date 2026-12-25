import 'dotenv/config';

const rawInterval = Number(process.env.SIM_INTERVAL_MS || 2500);
// Enforce the requirement: never pause more than 3 seconds between balls.
const simIntervalMs = Number.isFinite(rawInterval)
  ? Math.min(Math.max(rawInterval, 200), 3000)
  : 2500;

export const config = {
  port: Number(process.env.PORT || 5000),
  nodeEnv: process.env.NODE_ENV || 'development',
  mongoUri: process.env.MONGODB_URI || '',
  jwtSecret: process.env.JWT_SECRET || 'dev-only-secret-change-in-prod',
  adminEmail: (process.env.ADMIN_EMAIL || '').trim().toLowerCase(),
  adminPassword: process.env.ADMIN_PASSWORD || '',
  adminName: (process.env.ADMIN_NAME || 'Krikbuzz Admin').trim(),
  simIntervalMs,
  groqApiKey: process.env.GROQ_API_KEY || '',
  groqModel: process.env.GROQ_MODEL || 'llama-3.1-8b-instant',
};

export function validateConfig() {
  if (!config.mongoUri) {
    throw new Error('MONGODB_URI is required in .env');
  }
  if (config.nodeEnv === 'production' && config.jwtSecret === 'dev-only-secret-change-in-prod') {
    throw new Error('JWT_SECRET must be set in production');
  }
}
