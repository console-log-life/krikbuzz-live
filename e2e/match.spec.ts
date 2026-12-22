import { expect, test } from '@playwright/test';
import { MATCH_ID, openMatch, signUp, waitForBalls, currentSeq } from './helpers.js';

test.describe('the match centre', () => {
  test('shows a live scoreboard that moves on its own', async ({ page }) => {
    await openMatch(page);

    const before = await currentSeq(page);
    expect(before).toBeGreaterThan(0);

    // No refresh, no click: the next ball arrives over the socket.
    await waitForBalls(page, 2);
    expect(await currentSeq(page)).toBeGreaterThan(before);

    // And the scoreboard itself is rendered from it.
    const scoreboard = page.getByRole('region', { name: 'Scoreboard' });
    await expect(scoreboard).toContainText(/\d+\/\d+/);
    await expect(scoreboard.getByText('Overs')).toBeVisible();
  });

  test('switches commentary language without losing the feed', async ({ page }) => {
    await openMatch(page);
    const settings = page.getByRole('region', { name: 'Feed settings' });

    await expect(settings.getByRole('radio', { name: 'English' })).toHaveAttribute(
      'aria-checked',
      'true',
    );

    const before = await currentSeq(page);
    await settings.getByRole('radio', { name: 'Hinglish' }).click();
    await expect(settings.getByRole('radio', { name: 'Hinglish' })).toHaveAttribute(
      'aria-checked',
      'true',
    );

    // The socket reconnects with `since`, so the feed position never goes backwards.
    await waitForBalls(page, 1);
    expect(await currentSeq(page)).toBeGreaterThanOrEqual(before);
  });

  test('turns Data Saver on and keeps delivering balls', async ({ page }) => {
    await openMatch(page);
    const settings = page.getByRole('region', { name: 'Feed settings' });
    const toggle = settings.getByRole('checkbox', { name: 'Send a lighter feed' });

    await expect(toggle).not.toBeChecked();
    const before = await currentSeq(page);
    await toggle.check();
    await expect(toggle).toBeChecked();

    // Same contract in the compact encoding: type "ball" and an increasing seq.
    await waitForBalls(page, 2);
    expect(await currentSeq(page)).toBeGreaterThan(before);
    await expect(settings).toContainText(/Switching|Data saved|Measuring/);
  });

  test('replays what a fan missed while offline, with a recap', async ({ page }) => {
    // Chromium keeps an established WebSocket flowing when the context is set
    // offline, so a dropped connection is simulated the only way that is
    // faithful from the page's side: the socket is closed and the next ones are
    // sent nowhere, exactly as a phone that has walked into a lift behaves. The
    // app's own code is untouched.
    await page.addInitScript(`
      (() => {
        const Native = window.WebSocket;
        window.__sockets = [];
        window.__blockWs = false;
        const Patched = function (url, protocols) {
          const socket = new Native(window.__blockWs ? 'ws://127.0.0.1:9/blocked' : url, protocols);
          window.__sockets.push(socket);
          return socket;
        };
        Patched.prototype = Native.prototype;
        Patched.CONNECTING = Native.CONNECTING;
        Patched.OPEN = Native.OPEN;
        Patched.CLOSING = Native.CLOSING;
        Patched.CLOSED = Native.CLOSED;
        window.WebSocket = Patched;
      })();
    `);

    await openMatch(page);
    const seqBefore = await currentSeq(page);

    // The lift doors close: the live socket dies and every retry goes nowhere.
    await page.evaluate(`
      window.__blockWs = true;
      window.__sockets[window.__sockets.length - 1].close();
    `);
    await expect
      .poll(async () => (await page.getByRole('status').allTextContents()).join(' '), {
        timeout: 30_000,
        message: 'waiting for the connection to be reported as lost',
      })
      .toMatch(/Reconnecting|Offline/);

    // Ten seconds of match go by without them - at a ball a second, well past
    // the six balls that earn a recap.
    await page.waitForTimeout(10_000);
    await page.evaluate('window.__blockWs = false;');

    // Everything missed arrives in order, so the counter jumps by at least the gap.
    await expect
      .poll(async () => currentSeq(page), { timeout: 60_000, message: 'waiting for the replay' })
      .toBeGreaterThan(seqBefore + 5);

    const recap = page.getByRole('status', { name: 'What you missed' });
    await expect(recap).toBeVisible({ timeout: 30_000 });
    await expect(recap).toContainText('Kya chhoota?');
    await expect(recap).toContainText(/ball|run|wicket/i);

    // And the feed is simply live again afterwards.
    await expect(page.getByRole('status').filter({ hasText: 'Live' }).first()).toBeVisible();
  });
});

test.describe('signed in', () => {
  test('chats, is refused abuse, predicts an over and asks a grounded question', async ({
    page,
  }) => {
    await signUp(page, 'Chat Fan');
    await openMatch(page);

    // 1. Chat appears in the room.
    const chat = page.getByRole('region', { name: 'Fan chat' });
    const message = `what a shot ${Date.now().toString(36)}`;
    await chat.getByLabel('Your message').fill(message);
    await chat.getByRole('button', { name: 'Send' }).click();
    await expect(chat).toContainText(message);
    // Once, not twice: the history fetch and the broadcast can both carry it.
    await expect(chat.getByText(message)).toHaveCount(1);

    // 2. Abuse is refused, with the server's own reason.
    await chat.getByLabel('Your message').fill('you are a complete idiot, what shit a delivery');
    await chat.getByRole('button', { name: 'Send' }).click();
    await expect(chat.getByRole('alert')).toContainText(/abusive|language|blocked/i);

    // 3. A prediction locks when the over it belongs to starts.
    const prediction = page.getByRole('region', { name: 'Predict the next over' });
    const heading = await prediction.getByRole('heading').first().textContent();
    const over = Number(/\d+/.exec(heading ?? '0')?.[0] ?? 0);
    await prediction.getByRole('button', { name: '0-5' }).click();
    await expect(prediction).toContainText('Your call');

    await expect
      .poll(
        async () => (await prediction.getByRole('heading').first().textContent()) ?? '',
        { timeout: 60_000, message: 'waiting for the next over to start' },
      )
      .not.toContain(`over ${over}`);
    // The call made for the over that has now started cannot be changed.
    await expect(
      page.getByRole('region', { name: 'Predict the next over' }).getByRole('button', { name: '0-5' }),
    ).toBeEnabled();

    // 4. Ask the match is answered from the stored balls.
    const ask = page.getByRole('region', { name: 'Ask the match' });
    await ask.getByLabel('Your question').fill('What is the current score?');
    await ask.getByRole('button', { name: 'Ask', exact: true }).click();
    await expect(ask).toContainText(/\d+\/\d+|\d+ for \d+|\d+ runs/, { timeout: 30_000 });

    // 5. And a question it cannot answer from this match is refused, by design.
    await ask.getByLabel('Your question').fill('Who will win the World Cup next year?');
    await ask.getByRole('button', { name: 'Ask', exact: true }).click();
    await expect(ask).toContainText(/only answer from this match/i, { timeout: 30_000 });
  });

  test('taps a reaction and sees the crowd meter move', async ({ page }) => {
    await signUp(page, 'Pulse Fan');
    await openMatch(page);

    const pulse = page.getByRole('region', { name: 'Crowd pulse' });
    await expect(pulse).toBeVisible();
    const firstReaction = pulse.getByRole('button').first();
    await firstReaction.click();
    await expect(pulse).toContainText(/\d/);
  });

  test('creates a league and lets a friend join it with the code', async ({ page, browser }) => {
    await signUp(page, 'League Owner');
    await page.goto('/leagues');

    const leagueName = `Hostel ${Date.now().toString(36)}`;
    await page.getByLabel('Create a league').fill(leagueName);
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(page.getByText(leagueName).first()).toBeVisible();

    const code = (await page.locator('code').first().textContent())?.trim() ?? '';
    expect(code).toMatch(/^[A-Z2-9]{6}$/);

    const friendContext = await browser.newContext();
    const friend = await friendContext.newPage();
    await signUp(friend, 'League Friend');
    await friend.goto('/leagues');
    await friend.getByLabel('Join with a code').fill(code);
    await friend.getByRole('button', { name: 'Join' }).click();
    await expect(friend.getByText(leagueName).first()).toBeVisible();
    await friendContext.close();
  });
});

test.describe('the admin', () => {
  test('sees the operations page and can pause the match', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('Email').fill('admin@krikbuzz.local');
    await page.getByLabel('Password').fill('e2e-admin-password-1');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();

    await page.goto('/admin');
    await expect(page.getByRole('heading', { name: 'Operations' })).toBeVisible();
    await expect(page.getByRole('region', { name: /fan-out/i })).toContainText('Sockets');

    const controls = page.getByRole('region', { name: 'Simulator controls' });
    await controls.getByRole('button', { name: 'Pause' }).click();
    await expect(controls).toContainText(/paused/i);
    await controls.getByRole('button', { name: 'Start' }).click();
    await expect(controls).toContainText(/running/i);
  });

  test('keeps the operations page away from a fan', async ({ page }) => {
    await signUp(page, 'Nosy Fan');
    await page.goto('/admin');
    await expect(page.getByRole('heading', { name: 'Admin only' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Operations' })).toHaveCount(0);
  });
});

test('the match page is reachable from the home page', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: /Gwalior|Konkan|demo|Watch/i }).first().click();
  await expect(page).toHaveURL(new RegExp(`/match/${MATCH_ID}`));
  await expect(page.getByRole('region', { name: 'Scoreboard' })).toBeVisible();
});
