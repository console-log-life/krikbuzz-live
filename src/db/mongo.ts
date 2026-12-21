import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { logger } from '../util/logger.js';

mongoose.set('strictQuery', true);

export async function connectMongo(uri: string = env.mongoUri): Promise<typeof mongoose> {
  if (mongoose.connection.readyState === 1) return mongoose;
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10_000 });
  logger.info('mongo connected', { db: mongoose.connection.name });
  return mongoose;
}

export async function disconnectMongo(): Promise<void> {
  if (mongoose.connection.readyState === 0) return;
  await mongoose.disconnect();
}
