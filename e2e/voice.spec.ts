import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { openMatch, signUp } from './helpers.js';

/**
 * Asking the match out loud.
 *
 * Chromium here has no microphone, and headless speech recognition never
 * resolves, so the browser's two speech APIs are replaced before the page
 * loads: a recognition object the test can drive, and a `speechSynthesis` that
 * records what it was asked to say. Everything between those edges is the real
 * thing - the real component, the real request, the real answer built from this
 * match's stored balls.
 *
 * The scripts below are strings because this project's tsconfig has no DOM
 * library, which is also why `page.evaluate` is called with a string.
 */
const SPEECH_STUB = `
  window.__spoken = [];
  window.__cancelled = 0;
  class FakeRecognition {
    constructor() {
      window.__recognition = this;
      this.lang = '';
      this.continuous = false;
      this.interimResults = false;
      this.maxAlternatives = 1;
      this.onresult = null;
      this.onend = null;
      this.onerror = null;
    }
    start() {}
    stop() { if (this.onend) this.onend(); }
    abort() { this.stop(); }
    say(transcript, isFinal) {
      const result = { 0: { transcript }, length: 1, isFinal };
      if (this.onresult) this.onresult({ resultIndex: 0, results: { 0: result, length: 1 } });
    }
    fail(error) { if (this.onerror) this.onerror({ error }); }
  }
  Object.defineProperty(window, 'SpeechRecognition', {
    value: FakeRecognition, configurable: true, writable: true,
  });
  Object.defineProperty(window, 'speechSynthesis', {
    configurable: true,
    value: {
      speak: (utterance) => {
        window.__spoken.push({ text: utterance.text, lang: utterance.lang });
        if (utterance.onend) setTimeout(() => utterance.onend(), 10);
      },
      cancel: () => { window.__cancelled += 1; },
      getVoices: () => [],
    },
  });
  Object.defineProperty(window, 'SpeechSynthesisUtterance', {
    configurable: true,
    writable: true,
    value: class {
      constructor(text) { this.text = text; this.lang = ''; this.rate = 1; this.onend = null; this.onerror = null; }
    },
  });
`;

/** What `speechSynthesis.speak` was handed, in order. */
interface Spoken {
  text: string;
  lang: string;
}

async function spokenSoFar(page: Page): Promise<Spoken[]> {
  return (await page.evaluate('window.__spoken')) as Spoken[];
}

test.describe('asking the match by voice', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(SPEECH_STUB);
  });

  test('asks what it heard and reads the answer back', async ({ page }) => {
    await signUp(page, 'Voice Fan');
    await openMatch(page);

    const ask = page.getByRole('region', { name: 'Ask the match' });
    const voiceButton = ask.getByRole('button', { name: 'Ask by voice' });
    await expect(voiceButton).toBeVisible();

    await voiceButton.click();
    await expect(ask.getByRole('button', { name: 'Stop listening' })).toBeVisible();
    await expect(ask).toContainText('Listening… ask your question.');

    // What the fan is saying, while they are still saying it.
    await page.evaluate(`window.__recognition.say('what is the current', false)`);
    await expect(ask).toContainText('Heard: what is the current');

    // The finished sentence asks the question on its own: no button press.
    await page.evaluate(`window.__recognition.say('what is the current score', true)`);
    await expect(ask.getByLabel('Your question')).toHaveValue('what is the current score');

    // A real answer, from this match's own balls.
    const answer = ask.locator('.rounded-lg p').first();
    await expect(answer).toContainText(/\d+\/\d+/, { timeout: 30_000 });

    // And it was read out, in the language the answers are written in.
    const spoken = await spokenSoFar(page);
    expect(spoken).toHaveLength(1);
    expect(spoken[0]?.lang).toBe('en-IN');
    expect(await answer.innerText()).toBe(spoken[0]?.text);
  });

  test('stays quiet for a typed question until the fan asks it to read', async ({ page }) => {
    await signUp(page, 'Typing Fan');
    await openMatch(page);

    const ask = page.getByRole('region', { name: 'Ask the match' });
    await ask.getByLabel('Your question').fill('Who is the top scorer?');
    await ask.getByRole('button', { name: 'Ask', exact: true }).click();
    await expect(ask.locator('.rounded-lg p').first()).toContainText(/off \d+|yet\./, {
      timeout: 30_000,
    });

    expect(await spokenSoFar(page)).toHaveLength(0);

    await ask.getByRole('button', { name: 'Read this out' }).click();
    expect(await spokenSoFar(page)).toHaveLength(1);
  });

  test('says what to do when the microphone is blocked', async ({ page }) => {
    await signUp(page, 'Blocked Fan');
    await openMatch(page);

    const ask = page.getByRole('region', { name: 'Ask the match' });
    await ask.getByRole('button', { name: 'Ask by voice' }).click();
    await page.evaluate(`window.__recognition.fail('not-allowed')`);

    await expect(ask).toContainText('Microphone access was blocked');
    await expect(ask.getByRole('button', { name: 'Ask by voice' })).toBeVisible();

    // The text box still answers the same question, which is what the message says.
    await ask.getByLabel('Your question').fill('What is the score?');
    await ask.getByRole('button', { name: 'Ask', exact: true }).click();
    await expect(ask.locator('.rounded-lg p').first()).toContainText(/\d+\/\d+/, {
      timeout: 30_000,
    });
  });

  test('hides the voice controls in a browser without speech recognition', async ({ page }) => {
    await page.addInitScript(`
      Object.defineProperty(window, 'SpeechRecognition', { value: undefined, configurable: true });
      Object.defineProperty(window, 'webkitSpeechRecognition', { value: undefined, configurable: true });
    `);
    await signUp(page, 'Silent Fan');
    await openMatch(page);

    const ask = page.getByRole('region', { name: 'Ask the match' });
    await expect(ask.getByRole('button', { name: 'Ask by voice' })).toHaveCount(0);
    await expect(ask.getByRole('checkbox', { name: 'Read answers aloud' })).toHaveCount(0);
    await expect(ask.getByLabel('Your question')).toBeVisible();
  });
});
