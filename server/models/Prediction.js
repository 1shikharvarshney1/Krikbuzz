import mongoose from 'mongoose';

const predictionSchema = new mongoose.Schema({
  matchId: { type: String, required: true, index: true },
  loop: { type: Number, required: true },
  innings: { type: Number, enum: [1, 2], required: true },
  // 1-indexed over number.
  over: { type: Number, min: 1, required: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  userName: { type: String, required: true },
  bucket: {
    type: String,
    enum: ['0-5', '6-10', '11+'],
    required: true,
  },
  status: {
    type: String,
    enum: ['pending', 'scored'],
    default: 'pending',
  },
  points: { type: Number, default: 0 },
  actualRuns: { type: Number, default: null },
  actualBucket: { type: String, default: null },
  createdAt: { type: Date, default: Date.now },
});

// One prediction per fan per over, including the match loop number.
predictionSchema.index(
  { matchId: 1, loop: 1, innings: 1, over: 1, userId: 1 },
  { unique: true }
);

export const Prediction = mongoose.model('Prediction', predictionSchema);
