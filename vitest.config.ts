import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globalSetup: ['./tests/helpers/globalSetup.ts'],
    // Run in every file, in this order: the suite must not depend on what is in a
    // developer's .env — no real provider, and no ambient Redis.
    setupFiles: ['./tests/helpers/noAmbientServices.ts', './tests/helpers/noNetwork.ts'],
    // One in-memory MongoDB is shared by the suite, so files run one at a time.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
    include: ['tests/**/*.test.ts'],
  },
});
