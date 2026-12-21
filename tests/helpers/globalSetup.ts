import { MongoMemoryServer } from 'mongodb-memory-server';
import type { TestProject } from 'vitest/node';

let mongo: MongoMemoryServer | undefined;

export async function setup(project: TestProject): Promise<void> {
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
