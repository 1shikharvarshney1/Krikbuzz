import mongoose from 'mongoose';

const matchSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  title: { type: String, required: true },
  teamA: { type: String, required: true },
  teamB: { type: String, required: true },
  playersA: { type: [String], required: true },
  playersB: { type: [String], required: true },
  oversPerInnings: { type: Number, default: 20 },
  status: {
    type: String,
    enum: ['live', 'finished'],
    default: 'live',
  },
  loop: { type: Number, default: 1 },
  // Never resets, even after server restart or 24-hour ball TTL cleanup.
  lastSeq: { type: Number, default: 0 },
  innings: { type: Number, enum: [1, 2], default: 1 },
  battingTeam: { type: String, required: true },
  bowlingTeam: { type: String, required: true },
  target: { type: Number, default: null },
  striker: { type: String, required: true },
  nonStriker: { type: String, required: true },
  bowler: { type: String, required: true },
  nextBatterIndex: { type: Number, default: 2 },
  bowlerIndex: { type: Number, default: 0 },
  runs: { type: Number, default: 0 },
  wickets: { type: Number, default: 0 },
  legalBalls: { type: Number, default: 0 },
  inningsComplete: { type: Boolean, default: false },
  matchComplete: { type: Boolean, default: false },
  result: { type: String, default: '' },
  updatedAt: { type: Date, default: Date.now },
});

export const Match = mongoose.model('Match', matchSchema);
