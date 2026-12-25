import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createApp } from '../src/app.js';
import { clearDb, closeTestDb, useTestDb } from './helpers/db.js';
import { bearer, makeUser } from './helpers/auth.js';
import { TEST_MATCH_ID, seedMatch } from './helpers/match.js';
import { chatLimiter } from '../src/services/rateLimiter.js';
import { ChatMessage } from '../src/models/chatMessage.js';
import { localModeration, moderateChat } from '../src/features/moderation.js';

let app: Express;

beforeAll(async () => {
  await useTestDb();
  app = createApp();
});

afterAll(async () => {
  await closeTestDb();
});

beforeEach(async () => {
  await clearDb();
  chatLimiter.reset();
  await seedMatch();
});

const post = (token: string, text: string) =>
  request(app)
    .post(`/api/matches/${TEST_MATCH_ID}/chat`)
    .set('Authorization', bearer(token))
    .send({ text });

describe('chat rate limit', () => {
  it('allows five messages in ten seconds and returns 429 for the sixth', async () => {
    const fan = await makeUser('fan');

    for (let i = 0; i < 5; i += 1) {
      const response = await post(fan.token, `message ${i}`);
      expect(response.status).toBe(201);
    }

    const blocked = await post(fan.token, 'one too many');
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('rate_limited');
    expect(await ChatMessage.countDocuments()).toBe(5);
  });

  /**
   * The rule in full, on a fan who has never sent anything: five messages go
   * through, the sixth is refused, and the fan is allowed again once the oldest
   * of the five has aged out of the ten-second window. The wait is real rather
   * than mocked, because the thing under test is the clock.
   */
  it('refuses the sixth message and allows the fan again once the window passes', async () => {
    const fan = await makeUser('fan');

    const firstAt = Date.now();
    for (let i = 1; i <= 5; i += 1) {
      const response = await post(fan.token, `inside the window ${i}`);
      expect(response.status).toBe(201);
    }

    const blocked = await post(fan.token, 'the sixth');
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('rate_limited');
    expect(blocked.body.error.message).toContain('5 messages per 10 seconds');
    expect(blocked.body.error.details.retryAfterMs).toBeGreaterThan(0);
    expect(blocked.body.error.details.retryAfterMs).toBeLessThanOrEqual(10_000);
    // The refused message was never stored and never reached another fan.
    expect(await ChatMessage.countDocuments()).toBe(5);

    // Ask again until the window has slid far enough to admit one more.
    let allowedAgainAfterMs = 0;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const retry = await post(fan.token, 'after the window');
      if (retry.status === 201) {
        allowedAgainAfterMs = Date.now() - firstAt;
        break;
      }
      expect(retry.status).toBe(429);
    }

    // It came back, and not before the first of the five had expired.
    expect(allowedAgainAfterMs).toBeGreaterThanOrEqual(10_000);
    expect(allowedAgainAfterMs).toBeLessThan(15_000);
    expect(await ChatMessage.countDocuments()).toBe(6);
  }, 30_000);

  it('limits each fan separately', async () => {
    const one = await makeUser('fan');
    const two = await makeUser('fan');
    for (let i = 0; i < 5; i += 1) await post(one.token, `m${i}`);
    expect((await post(one.token, 'blocked')).status).toBe(429);
    expect((await post(two.token, 'allowed')).status).toBe(201);
  });
});

describe('chat moderation', () => {
  it('rejects abusive English with 422 and stores nothing', async () => {
    const fan = await makeUser('fan');
    const response = await post(fan.token, 'you are a complete bastard');
    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('message_rejected');
    expect(await ChatMessage.countDocuments()).toBe(0);
  });

  it('rejects common Hinglish abuse', async () => {
    const fan = await makeUser('fan');
    const response = await post(fan.token, 'ye bowler to chutiya hai');
    expect(response.status).toBe(422);
    expect(await ChatMessage.countDocuments()).toBe(0);
  });

  it('allows strong criticism that is not abuse', async () => {
    const fan = await makeUser('fan');
    const response = await post(fan.token, 'That was a terrible shot, worst captaincy of the season');
    expect(response.status).toBe(201);
    expect(await ChatMessage.countDocuments()).toBe(1);
  });

  it('keeps blocking abuse when the model is unavailable', async () => {
    // No GROQ_API_KEY is set in tests, so this is the fallback path.
    const verdict = await moderateChat('madarchod umpire');
    expect(verdict.allowed).toBe(false);

    expect(localModeration('bhenchod').allowed).toBe(false);
    expect(localModeration('g@andu').allowed).toBe(false);
    expect(localModeration('great over from the spinner').allowed).toBe(true);
  });
});

describe('chat history', () => {
  it('returns stored messages oldest first', async () => {
    const fan = await makeUser('fan');
    await post(fan.token, 'first');
    await post(fan.token, 'second');

    const response = await request(app).get(`/api/matches/${TEST_MATCH_ID}/chat`);
    expect(response.status).toBe(200);
    expect(response.body.messages.map((m: { text: string }) => m.text)).toEqual(['first', 'second']);
  });
});
