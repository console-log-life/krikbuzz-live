import { MongoMemoryServer } from 'mongodb-memory-server';
import type { TestProject } from 'vitest/node';

let mongo: MongoMemoryServer | undefined;

/**
 * One MongoDB for the whole suite.
 *
 * By default that is an in-memory server, so `npm test` needs nothing installed.
 * `MONGODB_TEST_URI` points the suite at a MongoDB that is already running
 * instead, which is what CI does: the workflow already has a mongo service, and
 * downloading a 100 MB binary to run beside it would only make the build slower.
 */
export async function setup(project: TestProject): Promise<void> {
  const existing = process.env['MONGODB_TEST_URI'];
  if (existing && existing.length > 0) {
    project.provide('mongoUri', existing);
    return;
  }
  mongo = await MongoMemoryServer.create({ instance: { dbName: 'krikbuzz_test' } });
  project.provide('mongoUri', mongo.getUri());
}

export async function teardown(): Promise<void> {
  await mongo?.stop();
}

declare module 'vitest' {
  interface ProvidedContext {
    mongoUri: string;
  }
}
