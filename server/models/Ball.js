import mongoose from 'mongoose';

const ballSchema = new mongoose.Schema({
  matchId: { type: String, required: true, index: true },
  seq: { type: Number, required: true },
  loop: { type: Number, required: true },
  innings: { type: Number, enum: [1, 2], required: true },
  // Overs are 1-indexed everywhere (1..20).
  over: { type: Number, min: 1, required: true },
  ballInOver: { type: Number, min: 1, max: 6, required: true },
  batter: { type: String, required: true },
  nonStriker: { type: String, required: true },
  bowler: { type: String, required: true },
  runsOffBat: { type: Number, required: true, default: 0 },
  extraType: {
    type: String,
    enum: ['none', 'wide', 'noball', 'bye', 'legbye'],
    default: 'none',
  },
  extras: { type: Number, required: true, default: 0 },
  totalRuns: { type: Number, required: true, default: 0 },
  isLegal: { type: Boolean, required: true },
  isWicket: { type: Boolean, default: false },
  wicketType: { type: String, default: null },
  dismissedPlayer: { type: String, default: null },
  commentary: { type: String, default: '' },
  score: {
    runs: { type: Number, required: true },
    wickets: { type: Number, required: true },
    overs: { type: String, required: true },
    runRate: { type: Number, required: true },
  },
  inningsComplete: { type: Boolean, default: false },
  matchComplete: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now },
});

ballSchema.index({ matchId: 1, seq: 1 }, { unique: true });
ballSchema.index({ matchId: 1, loop: 1, innings: 1, over: 1 });
// Keep only the last 24 hours of balls (86400 seconds).
ballSchema.index({ createdAt: 1 }, { expireAfterSeconds: 86400 });

export const Ball = mongoose.model('Ball', ballSchema);
