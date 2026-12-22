import { expect, test } from '@playwright/test';
import { openMatch, signUp } from './helpers.js';

/**
 * The screenshots in the README, taken from the running app rather than drawn.
 *
 *   npm run shots
 *
 * Run on its own config so an ordinary `npm run e2e` does not rewrite the
 * images, and in a fixed viewport so they stay comparable between runs.
 */
const SHOTS = 'docs/screenshots';

const MOBILE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 860 };

test.describe.configure({ mode: 'serial' });

test.beforeEach(async ({ page }) => {
  // With E2E_WEB_DEV the client is the dev server, which paints a badge in the
  // corner. It is not part of the app, so keep it out of the pictures.
  // A string, not a function: these tests are compiled without the DOM types.
  await page.addInitScript(`
    (() => {
      const hide = () => {
        const style = document.createElement('style');
        style.textContent = 'nextjs-portal { display: none !important; }';
        document.head.appendChild(style);
      };
      if (document.head) hide();
      else document.addEventListener('DOMContentLoaded', hide);
    })();
  `);
});

test('mobile: the match centre', async ({ page }) => {
  await page.setViewportSize(MOBILE);
  await signUp(page, 'Screenshot Fan');
  await openMatch(page);
  // Let a couple of balls land so the feed and the worm have something to show.
  await page.waitForTimeout(4_000);
  await page.screenshot({ path: `${SHOTS}/mobile-match.png` });

  const pulse = page.getByRole('region', { name: 'Crowd pulse' });
  await pulse.scrollIntoViewIfNeeded();
  await pulse.getByRole('button').first().click();
  await page.waitForTimeout(1_500);
  await page.screenshot({ path: `${SHOTS}/mobile-pulse.png` });

  const chat = page.getByRole('region', { name: 'Fan chat' });
  await chat.getByLabel('Your message').fill('Brilliant over, that');
  await chat.getByRole('button', { name: 'Send' }).click();
  await expect(chat).toContainText('Brilliant over');
  const ask = page.getByRole('region', { name: 'Ask the match' });
  await ask.getByLabel('Your question').fill('Who is the top scorer?');
  await ask.getByRole('button', { name: 'Ask', exact: true }).click();
  await page.waitForTimeout(2_000);
  await ask.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/mobile-chat-ask.png` });
});

test('mobile: Data Saver', async ({ page }) => {
  await page.setViewportSize(MOBILE);
  await openMatch(page);
  const settings = page.getByRole('region', { name: 'Feed settings' });
  await settings.getByRole('checkbox', { name: 'Send a lighter feed' }).check();
  await page.waitForTimeout(16_000); // the usage figure arrives with the heartbeat
  await settings.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/mobile-data-saver.png` });
});

test('desktop: the match centre', async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await signUp(page, 'Desktop Fan');
  await openMatch(page);
  await page.waitForTimeout(5_000);
  await page.screenshot({ path: `${SHOTS}/desktop-match.png` });
});

test('desktop: leagues', async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await signUp(page, 'Desktop League Fan');
  await page.goto('/leagues');
  await page.getByLabel('Create a league').fill('Hostel Block C');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByText('Hostel Block C').first()).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/desktop-leagues.png` });
});

test('desktop: the operations page', async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await page.goto('/login');
  await page.getByLabel('Email').fill('admin@krikbuzz.local');
  await page.getByLabel('Password').fill('e2e-admin-password-1');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: 'Operations' })).toBeVisible();
  await page.waitForTimeout(2_000);
  await page.screenshot({ path: `${SHOTS}/desktop-admin.png`, fullPage: true });
});
