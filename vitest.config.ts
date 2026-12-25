import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globalSetup: ['./tests/helpers/globalSetup.ts'],
    // Runs in every file: no test may call a real provider, whatever is in .env.
    setupFiles: ['./tests/helpers/noNetwork.ts'],
    // One in-memory MongoDB is shared by the suite, so files run one at a time.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
    include: ['tests/**/*.test.ts'],
  },
});
