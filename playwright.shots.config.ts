import { defineConfig } from '@playwright/test';
import base from './playwright.config.js';

/**
 * The screenshot run. Same servers, same match, only this one file - so
 * `npm run e2e` never rewrites the images in `docs/screenshots/`.
 */
export default defineConfig({
  ...base,
  testMatch: /screenshots\.spec\.ts/,
  // The base config ignores this file; here it is the only one that runs.
  testIgnore: [],
  retries: 0,
  // The dev server compiles a route the first time it is asked for it, which on
  // a small machine is slower than anything the tests themselves do.
  timeout: 240_000,
  expect: { timeout: 60_000 },
});
