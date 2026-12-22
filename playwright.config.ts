import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests: a real browser against the real server and the real web
 * client. They start both themselves, so the only thing that has to be running
 * already is MongoDB (`docker compose up -d`, or the service container in CI).
 *
 * The simulator runs at one ball a second here instead of 2.5, so an over is
 * about six seconds and a test can watch a prediction lock, go offline long
 * enough to miss six balls, and come back - without any of it being slow.
 */
const API_PORT = 4100;
const WEB_PORT = 3100;
const API_URL = `http://127.0.0.1:${API_PORT}`;
const WEB_URL = `http://127.0.0.1:${WEB_PORT}`;

const serverEnv = {
  PORT: String(API_PORT),
  MONGODB_URI: process.env['E2E_MONGODB_URI'] ?? 'mongodb://127.0.0.1:27017/krikbuzz_e2e',
  JWT_SECRET: 'e2e-only-secret-value-123456',
  ADMIN_EMAIL: 'admin@krikbuzz.local',
  ADMIN_PASSWORD: 'e2e-admin-password-1',
  BALL_INTERVAL_MS: '1000',
  CORS_ORIGIN: '*',
  LOG_LEVEL: 'warn',
  // Keep the model out of it: every AI answer in these tests is the template
  // path, which is the one that must work without a key anyway.
  GROQ_API_KEY: '',
};

export default defineConfig({
  testDir: './e2e',
  // The screenshot run has its own config; see playwright.shots.config.ts.
  testIgnore: /screenshots\.spec\.ts/,
  // One worker: the tests share one live match, and a prediction or a chat
  // message from another worker would be another test's surprise.
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env['CI'],
  retries: process.env['CI'] ? 1 : 0,
  timeout: 90_000,
  expect: { timeout: 20_000 },
  reporter: process.env['CI'] ? [['github'], ['list']] : [['list']],
  use: {
    baseURL: WEB_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'node dist/index.js',
      url: `${API_URL}/api/health`,
      reuseExistingServer: !process.env['CI'],
      timeout: 60_000,
      stdout: 'pipe',
      stderr: 'pipe',
      env: serverEnv,
    },
    {
      // The client on its own port, so a dev server on 3000 can stay up. Normally
      // the built client; E2E_WEB_DEV=1 runs the dev server instead, which is how
      // the screenshots get taken on a machine too small for a production build.
      command: process.env['E2E_WEB_DEV']
        ? `npx next dev -p ${WEB_PORT}`
        : `npx next start -p ${WEB_PORT}`,
      cwd: 'web',
      url: WEB_URL,
      reuseExistingServer: !process.env['CI'],
      timeout: 120_000,
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        NEXT_PUBLIC_API_URL: API_URL,
        NEXT_PUBLIC_WS_URL: `ws://127.0.0.1:${API_PORT}/ws`,
        PORT: String(WEB_PORT),
      },
    },
  ],
});

export { API_URL, WEB_URL };
