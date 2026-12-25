import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { config } from './config.js';
import { User } from './models/User.js';

export async function connectDB(uri = config.mongoUri) {
  await mongoose.connect(uri);
  return mongoose.connection;
}

export async function disconnectDB() {
  await mongoose.disconnect();
}

export async function seedAdmin() {
  if (!config.adminEmail || !config.adminPassword) {
    console.warn('[seedAdmin] ADMIN_EMAIL or ADMIN_PASSWORD not set; skipping admin seed.');
    return null;
  }

  const existing = await User.findOne({ email: config.adminEmail });
  if (existing) {
    if (existing.role !== 'admin') {
      existing.role = 'admin';
      await existing.save();
    }
    return existing;
  }

  const passwordHash = await bcrypt.hash(config.adminPassword, 10);
  const admin = await User.create({
    email: config.adminEmail,
    name: config.adminName,
    passwordHash,
    role: 'admin',
  });
  console.log(`[seedAdmin] Created admin user: ${admin.email}`);
  return admin;
}
