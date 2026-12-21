import mongoose from 'mongoose';
import { inject } from 'vitest';
import { connectMongo, disconnectMongo } from '../../src/db/mongo.js';

export async function useTestDb(): Promise<void> {
  await connectMongo(inject('mongoUri'));
}

export async function closeTestDb(): Promise<void> {
  await disconnectMongo();
}

/** Empties every collection between tests so cases cannot leak into each other. */
export async function clearDb(): Promise<void> {
  const { collections } = mongoose.connection;
  await Promise.all(Object.values(collections).map((collection) => collection.deleteMany({})));
}
