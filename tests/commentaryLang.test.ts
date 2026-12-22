import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createApp } from '../src/app.js';
import { clearDb, closeTestDb, useTestDb } from './helpers/db.js';
import { seedMatch, TEST_MATCH_ID } from './helpers/match.js';
import { Commentary } from '../src/models/commentary.js';
import { Hub } from '../src/ws/hub.js';
import { commentaryQueue, generateCommentary, templateLine } from '../src/features/commentary.js';
import {
  LANGUAGES,
  LANGUAGE_LABELS,
  isLang,
  templateLineFor,
  type Lang,
} from '../src/features/commentaryTemplates.js';
import { setLlmProvider, GroqProvider } from '../src/llm/index.js';
import type { BallPayload } from '../src/models/ball.js';
import type { CommentaryMessage } from '../src/ws/messages.js';

const unconfigured = new GroqProvider('', 'model', 'http://localhost');

function ball(overrides: Partial<BallPayload> = {}): BallPayload {
  return {
    matchId: TEST_MATCH_ID,
    seq: 12,
    cycle: 1,
    innings: 1,
    over: 4,
    ballInOver: 3,
    isLegal: true,
    runsBat: 0,
    extras: { type: null, runs: 0 },
    wicket: null,
    batter: 'R. Deshmukh',
    nonStriker: 'A. Sethi',
    bowler: 'C. Nayak',
    battingTeam: 'Gwalior Gladiators',
    bowlingTeam: 'Konkan Kings',
    timestamp: new Date().toISOString(),
    score: { runs: 38, wickets: 1, overs: '4.3', runRate: 8.44 },
    ...overrides,
  };
}

/** Every outcome the simulator can produce. */
const OUTCOMES: { name: string; ball: BallPayload }[] = [
  { name: 'dot', ball: ball({ runsBat: 0 }) },
  { name: 'one', ball: ball({ runsBat: 1 }) },
  { name: 'two', ball: ball({ runsBat: 2 }) },
  { name: 'three', ball: ball({ runsBat: 3 }) },
  { name: 'four', ball: ball({ runsBat: 4 }) },
  { name: 'six', ball: ball({ runsBat: 6 }) },
  { name: 'wicket', ball: ball({ wicket: { kind: 'caught', playerOut: 'R. Deshmukh' } }) },
  { name: 'wide', ball: ball({ isLegal: false, extras: { type: 'wide', runs: 1 } }) },
  { name: 'no-ball', ball: ball({ isLegal: false, extras: { type: 'no-ball', runs: 1 } }) },
  { name: 'bye', ball: ball({ extras: { type: 'bye', runs: 4 } }) },
  { name: 'leg-bye', ball: ball({ extras: { type: 'leg-bye', runs: 2 } }) },
];

function fakeSocket() {
  const sent: string[] = [];
  return {
    readyState: 1,
    send: (data: unknown) => sent.push(String(data)),
    close: () => undefined,
    sent,
    parsed: () => sent.map((raw) => JSON.parse(raw) as CommentaryMessage),
  };
}

afterEach(() => {
  setLlmProvider(unconfigured);
});

describe('language catalogue', () => {
  it('offers English, Hindi and Hinglish', () => {
    expect(LANGUAGES).toEqual(['en', 'hi', 'hinglish']);
    expect(Object.keys(LANGUAGE_LABELS)).toEqual(['en', 'hi', 'hinglish']);
    expect(isLang('hi')).toBe(true);
    expect(isLang('fr')).toBe(false);
    expect(isLang(7)).toBe(false);
  });
});

describe('templates', () => {
  it('has a line for every outcome in every language', () => {
    for (const lang of LANGUAGES) {
      for (const outcome of OUTCOMES) {
        const line = templateLineFor(outcome.ball, lang);
        expect(line.length, `${lang}/${outcome.name}`).toBeGreaterThan(10);
        // Always grounded in the ball: the over and the bowler are in every line.
        expect(line, `${lang}/${outcome.name}`).toContain('4.3');
        expect(line, `${lang}/${outcome.name}`).toContain('C. Nayak');
      }
    }
  });

  it('says something different in each language', () => {
    for (const outcome of OUTCOMES) {
      const lines = LANGUAGES.map((lang) => templateLineFor(outcome.ball, lang));
      expect(new Set(lines).size, outcome.name).toBe(LANGUAGES.length);
    }
  });

  it('writes Hindi in Devanagari and keeps player names as they are', () => {
    const line = templateLineFor(ball({ runsBat: 4 }), 'hi');
    expect(line).toMatch(/[\u0900-\u097f]/);
    expect(line).toContain('R. Deshmukh');
    expect(line).toContain('चौका');
  });

  it('writes Hinglish in Roman script', () => {
    const six = templateLineFor(ball({ runsBat: 6 }), 'hinglish');
    expect(six).not.toMatch(/[\u0900-\u097f]/);
    expect(six).toContain('Chhakka');
    expect(templateLineFor(ball({ runsBat: 4 }), 'hinglish')).toContain('Chauka');
  });

  it('leaves the English line exactly as the feed has always had it', () => {
    expect(templateLine(ball({ runsBat: 4 }))).toContain('FOUR, beautifully timed');
    expect(templateLineFor(ball({ runsBat: 4 }))).toBe(templateLine(ball({ runsBat: 4 })));
  });

  it('names the dismissal in each language', () => {
    const out = ball({ wicket: { kind: 'lbw', playerOut: 'A. Sethi' } });
    expect(templateLineFor(out, 'en')).toContain('lbw');
    expect(templateLineFor(out, 'hi')).toContain('एलबीडब्ल्यू');
    expect(templateLineFor(out, 'hinglish')).toContain('LBW');
  });
});

describe('which languages are generated', () => {
  it('produces English only when nobody has asked for anything else', () => {
    expect(commentaryQueue.languagesFor('a-match-with-no-fans')).toEqual(['en']);
  });

  it('produces a language as soon as one fan is reading it', () => {
    const hub = new Hub();
    hub.register(fakeSocket() as never, TEST_MATCH_ID, 0, { lang: 'hi' });
    expect(hub.activeLanguages(TEST_MATCH_ID)).toEqual(['hi']);

    hub.register(fakeSocket() as never, TEST_MATCH_ID, 0, { lang: 'hinglish' });
    expect(new Set(hub.activeLanguages(TEST_MATCH_ID))).toEqual(new Set(['hi', 'hinglish']));
  });

  it('counts a language once however many fans are reading it', () => {
    const hub = new Hub();
    for (let i = 0; i < 5; i += 1) {
      hub.register(fakeSocket() as never, TEST_MATCH_ID, 0, { lang: 'hi' });
    }
    expect(hub.activeLanguages(TEST_MATCH_ID)).toEqual(['hi']);
  });

  it('defaults a client that asks for nothing to English', () => {
    const hub = new Hub();
    const client = hub.register(fakeSocket() as never, TEST_MATCH_ID, 0);
    expect(client.lang).toBe('en');
    expect(client.mode).toBe('full');
  });
});

describe('who receives a line', () => {
  function message(lang: Lang): CommentaryMessage {
    return {
      type: 'commentary',
      matchId: TEST_MATCH_ID,
      ballSeq: 12,
      text: `line in ${lang}`,
      source: 'template',
      lang,
      notable: false,
    };
  }

  it('sends a line only to the fans reading that language', () => {
    const hub = new Hub();
    const english = fakeSocket();
    const hindi = fakeSocket();
    const hinglish = fakeSocket();
    const clients = [
      hub.register(english as never, TEST_MATCH_ID, 0, { lang: 'en' }),
      hub.register(hindi as never, TEST_MATCH_ID, 0, { lang: 'hi' }),
      hub.register(hinglish as never, TEST_MATCH_ID, 0, { lang: 'hinglish' }),
    ];
    for (const client of clients) hub.goLive(client, []);

    expect(hub.broadcastCommentary(message('hi'))).toBe(1);
    expect(hindi.parsed().map((m) => m.text)).toEqual(['line in hi']);
    expect(english.sent).toHaveLength(0);
    expect(hinglish.sent).toHaveLength(0);

    expect(hub.broadcastCommentary(message('en'))).toBe(1);
    expect(english.parsed().map((m) => m.text)).toEqual(['line in en']);
  });

  it('delivers nothing when no fan reads that language', () => {
    const hub = new Hub();
    const client = hub.register(fakeSocket() as never, TEST_MATCH_ID, 0, { lang: 'en' });
    hub.goLive(client, []);
    expect(hub.broadcastCommentary(message('hinglish'))).toBe(0);
  });
});

describe('grounding in every language', () => {
  it('falls back to the template with no model configured', async () => {
    for (const lang of LANGUAGES) {
      const result = await generateCommentary(ball({ runsBat: 6 }), lang);
      expect(result.source).toBe('template');
      expect(result.text).toBe(templateLineFor(ball({ runsBat: 6 }), lang));
    }
  });

  it('accepts a model line whose numbers come from the ball', async () => {
    setLlmProvider({
      name: 'fake',
      isConfigured: () => true,
      complete: async () => ({
        text: 'Deshmukh drives for 4 and the score is 38 for 1.',
        provider: 'fake',
        model: 'fake-1',
        latencyMs: 1,
      }),
    });
    const result = await generateCommentary(ball({ runsBat: 4 }), 'en');
    expect(result.source).toBe('llm');
  });

  it('rejects a line that invents a number', async () => {
    setLlmProvider({
      name: 'fake',
      isConfigured: () => true,
      complete: async () => ({
        // 77 is nowhere in this ball's data.
        text: 'That takes Deshmukh to 77 off 41 balls.',
        provider: 'fake',
        model: 'fake-1',
        latencyMs: 1,
      }),
    });
    const result = await generateCommentary(ball({ runsBat: 4 }), 'en');
    expect(result.source).toBe('template');
    expect(result.text).not.toContain('77');
  });

  it('rejects an invented number written in Devanagari digits', async () => {
    setLlmProvider({
      name: 'fake',
      isConfigured: () => true,
      complete: async () => ({
        // ७७ is 77, which the ball data does not contain.
        text: 'देशमुख अब ७७ रन पर पहुँच गए हैं।',
        provider: 'fake',
        model: 'fake-1',
        latencyMs: 1,
      }),
    });
    const result = await generateCommentary(ball({ runsBat: 4 }), 'hi');
    expect(result.source).toBe('template');
    expect(result.text).toBe(templateLineFor(ball({ runsBat: 4 }), 'hi'));
  });

  it('accepts a Hindi line whose Devanagari digits do come from the ball', async () => {
    setLlmProvider({
      name: 'fake',
      isConfigured: () => true,
      complete: async () => ({
        text: 'शानदार चौका, स्कोर ३८ रन।',
        provider: 'fake',
        model: 'fake-1',
        latencyMs: 1,
      }),
    });
    const result = await generateCommentary(ball({ runsBat: 4 }), 'hi');
    expect(result.source).toBe('llm');
  });
});

describe('GET /api/matches/:id/commentary', () => {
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
    await seedMatch();
    await Commentary.create([
      { matchId: TEST_MATCH_ID, ballSeq: 1, lang: 'en', text: 'no run', source: 'template' },
      { matchId: TEST_MATCH_ID, ballSeq: 1, lang: 'hi', text: 'कोई रन नहीं', source: 'template' },
      { matchId: TEST_MATCH_ID, ballSeq: 2, lang: 'en', text: 'FOUR', source: 'template' },
      { matchId: TEST_MATCH_ID, ballSeq: 2, lang: 'hinglish', text: 'Chauka!', source: 'template' },
    ]);
  });

  it('defaults to English when no language is asked for', async () => {
    const response = await request(app).get(`/api/matches/${TEST_MATCH_ID}/commentary`);
    expect(response.status).toBe(200);
    expect(response.body.lang).toBe('en');
    expect(response.body.commentary.map((line: { text: string }) => line.text)).toEqual([
      'no run',
      'FOUR',
    ]);
  });

  it('returns only the requested language', async () => {
    const hindi = await request(app).get(`/api/matches/${TEST_MATCH_ID}/commentary?lang=hi`);
    expect(hindi.body.commentary).toHaveLength(1);
    expect(hindi.body.commentary[0].text).toBe('कोई रन नहीं');

    const hinglish = await request(app).get(
      `/api/matches/${TEST_MATCH_ID}/commentary?lang=hinglish`,
    );
    expect(hinglish.body.commentary.map((line: { text: string }) => line.text)).toEqual(['Chauka!']);
  });

  it('falls back to English for a language it does not have', async () => {
    const response = await request(app).get(`/api/matches/${TEST_MATCH_ID}/commentary?lang=fr`);
    expect(response.body.lang).toBe('en');
  });

  it('stores one row per ball per language', async () => {
    expect(await Commentary.countDocuments({ matchId: TEST_MATCH_ID, ballSeq: 1 })).toBe(2);
  });
});
