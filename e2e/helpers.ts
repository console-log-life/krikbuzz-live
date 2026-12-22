import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';

export const MATCH_ID = process.env['E2E_MATCH_ID'] ?? 'demo';

/** A fresh email every run, so signing up never collides with an earlier one. */
export function uniqueEmail(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}@example.com`;
}

/** The password rule the server enforces: 10+, a letter, a digit, four distinct. */
export const PASSWORD = 'krikbuzz-e2e-7';

/** Signs a new fan up through the real form and waits for the header to change. */
export async function signUp(page: Page, name: string): Promise<string> {
  const email = uniqueEmail(name.toLowerCase().replace(/[^a-z]+/g, '-'));
  await page.goto('/login');
  await page.getByRole('button', { name: 'Create one' }).click();
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  return email;
}

/**
 * Opens the match centre and waits for the feed to go live *with a ball in it*.
 *
 * A server that has just started resets the match, so for the first couple of
 * seconds the page is correctly live on ball #0. Waiting for the first ball
 * keeps every test that follows from racing the simulator.
 */
export async function openMatch(page: Page): Promise<void> {
  await page.goto(`/match/${MATCH_ID}`);
  await expect(page.getByRole('region', { name: 'Scoreboard' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Live' }).first()).toBeVisible();
  await expect
    .poll(async () => currentSeq(page), { timeout: 30_000, message: 'waiting for the first ball' })
    .toBeGreaterThan(0);
}

/** The ball number in the connection status line, which only ever grows. */
export async function currentSeq(page: Page): Promise<number> {
  const status = page.getByRole('status').filter({ hasText: /ball #\d+/ }).first();
  const text = (await status.textContent()) ?? '';
  const match = /ball #(\d+)/.exec(text);
  return match ? Number(match[1]) : 0;
}

/** Waits until the feed has moved on by `count` balls. */
export async function waitForBalls(page: Page, count: number): Promise<number> {
  const from = await currentSeq(page);
  await expect
    .poll(async () => currentSeq(page), { timeout: 60_000, message: `waiting for ${count} balls` })
    .toBeGreaterThanOrEqual(from + count);
  return from;
}
