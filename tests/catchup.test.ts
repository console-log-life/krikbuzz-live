import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Express } from 'express';
import WebSocket from 'ws';
import { createApp } from '../src/app.js';
import { attachWebSocketServer } from '../src/ws/server.js';
import { clearDb, closeTestDb, useTestDb } from './helpers/db.js';
import { seedMatch, TEST_MATCH_ID } from './helpers/match.js';
import { Simulator } from '../src/sim/simulator.js';
import { hub } from '../src/ws/hub.js';
import {
  MIN_RECAP_BALLS,
  buildCatchupFacts,
  templateRecap,
  writeRecap,
} from '../src/features/catchup.js';
import { recapForBalls } from '../src/services/catchupService.js';
import { setLlmProvider, GroqProvider } from '../src/llm/index.js';
import type { BallPayload } from '../src/models/ball.js';

const unconfigured = new GroqProvider('', 'model', 'http://localhost');

function ball(overrides: Partial<BallPayload> = {}): BallPayload {
  return {
    matchId: TEST_MATCH_ID,
    seq: 1,
    cycle: 1,
    innings: 1,
    over: 0,
    ballInOver: 1,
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
    score: { runs: 0, wickets: 0, overs: '0.1', runRate: 0 },
    ...overrides,
  };
}

/** A known stretch: 14 balls, 22 runs, 2 wickets, one four and two sixes. */
function knownGap(): BallPayload[] {
  const plan: Partial<BallPayload>[] = [
    { runsBat: 1 },
    { runsBat: 0 },
    { runsBat: 6 },
    { runsBat: 4 },
    { runsBat: 0, wicket: { kind: 'caught', playerOut: 'R. Deshmukh' } },
    { runsBat: 1 },
    { runsBat: 0, isLegal: false, extras: { type: 'wide', runs: 1 } },
    { runsBat: 2 },
    { runsBat: 6 },
    { runsBat: 0 },
    { runsBat: 0, wicket: { kind: 'run-out', playerOut: 'A. Sethi' } },
    { runsBat: 0 },
    { runsBat: 0, extras: { type: 'leg-bye', runs: 1 } },
    { runsBat: 0 },
  ];

  let runs = 0;
  let wickets = 0;
  return plan.map((step, index) => {
    runs += (step.runsBat ?? 0) + (step.extras?.runs ?? 0);
    if (step.wicket) wickets += 1;
    return ball({
      ...step,
      seq: index + 5,
      batter: index < 5 ? 'R. Deshmukh' : 'M. Pillai',
      bowler: index < 7 ? 'C. Nayak' : 'O. Rane',
      score: { runs, wickets, overs: '2.2', runRate: 9 },
    });
  });
}

afterEach(() => {
  setLlmProvider(unconfigured);
});

describe('catch-up facts', () => {
  it('counts a known stretch of balls correctly', () => {
    const facts = buildCatchupFacts(knownGap(), 48, 31);
    expect(facts).not.toBeNull();
    expect(facts).toMatchObject({
      balls: 14,
      legalBalls: 13,
      runs: 22,
      wickets: 2,
      fours: 1,
      sixes: 2,
      extras: 2,
      fromSeq: 4,
      toSeq: 18,
      winProbabilityFrom: 48,
      winProbabilityTo: 31,
    });
  });

  it('names the top scorer and the bowler with most wickets in the gap', () => {
    const facts = buildCatchupFacts(knownGap());
    // R. Deshmukh faced the first five and made 1 + 6 + 4 = 11 before falling.
    expect(facts?.topScorer).toEqual({ name: 'R. Deshmukh', runs: 11, balls: 5 });
    // The run-out is not credited to a bowler, so C. Nayak's single wicket leads.
    expect(facts?.topBowler).toEqual({ name: 'C. Nayak', wickets: 1 });
    expect(facts?.dismissals).toEqual([
      { playerOut: 'R. Deshmukh', kind: 'caught' },
      { playerOut: 'A. Sethi', kind: 'run-out' },
    ]);
  });

  it('does not credit a batter with runs off a wide', () => {
    const facts = buildCatchupFacts([
      ball({ seq: 1, runsBat: 0, isLegal: false, extras: { type: 'wide', runs: 1 } }),
      ball({ seq: 2, runsBat: 0, isLegal: false, extras: { type: 'wide', runs: 1 } }),
    ]);
    expect(facts?.runs).toBe(2);
    expect(facts?.topScorer).toBeNull();
    expect(facts?.legalBalls).toBe(0);
  });

  it('returns nothing for an empty gap', () => {
    expect(buildCatchupFacts([])).toBeNull();
  });
});

describe('recap text', () => {
  it('states the facts, including the win probability move', () => {
    const facts = buildCatchupFacts(knownGap(), 48, 31)!;
    const text = templateRecap(facts);
    expect(text).toContain('While you were away');
    expect(text).toContain('14 balls');
    expect(text).toContain('22 run');
    expect(text).toContain('2 wickets');
    expect(text).toContain('2 sixes');
    expect(text).toContain('48%');
    expect(text).toContain('31%');
  });

  it('leaves the win probability out when it is not known', () => {
    const facts = buildCatchupFacts(knownGap())!;
    expect(templateRecap(facts)).not.toContain('%');
  });

  it('falls back to the template with no model configured', async () => {
    const facts = buildCatchupFacts(knownGap(), 48, 31)!;
    const recap = await writeRecap(facts);
    expect(recap.source).toBe('template');
    expect(recap.text).toBe(templateRecap(facts));
  });

  it('uses a model rewrite that sticks to the facts', async () => {
    const facts = buildCatchupFacts(knownGap(), 48, 31)!;
    setLlmProvider({
      name: 'fake',
      isConfigured: () => true,
      complete: async () => ({
        text: 'Two wickets went down in those 14 balls while 22 runs came.',
        provider: 'fake',
        model: 'fake-1',
        latencyMs: 1,
      }),
    });
    const recap = await writeRecap(facts);
    expect(recap.source).toBe('llm');
    expect(recap.text).toContain('14 balls');
  });

  it('rejects a rewrite that invents a number', async () => {
    const facts = buildCatchupFacts(knownGap(), 48, 31)!;
    setLlmProvider({
      name: 'fake',
      isConfigured: () => true,
      complete: async () => ({
        // 73 appears nowhere in the facts.
        text: 'A blazing 73 off 30 turned the game in those 14 balls.',
        provider: 'fake',
        model: 'fake-1',
        latencyMs: 1,
      }),
    });
    const recap = await writeRecap(facts);
    expect(recap.source).toBe('template');
    expect(recap.text).not.toContain('73');
  });
});

describe('recap threshold', () => {
  it('is not built for fewer than six missed balls', async () => {
    const short = knownGap().slice(0, MIN_RECAP_BALLS - 1);
    expect(await recapForBalls(TEST_MATCH_ID, short)).toBeNull();
  });
});

describe('catch-up over HTTP and the socket', () => {
  let app: Express;
  let server: http.Server;
  let port: number;
  let simulator: Simulator;

  beforeAll(async () => {
    await useTestDb();
    app = createApp();
    server = http.createServer(createApp());
    attachWebSocketServer(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    hub.closeAll();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closeTestDb();
  });

  beforeEach(async () => {
    await clearDb();
    await seedMatch();
    simulator = new Simulator(TEST_MATCH_ID, 20);
    await simulator.init();
  });

  it('serves a recap on demand once enough balls have been missed', async () => {
    for (let i = 0; i < 10; i += 1) await simulator.bowlOne();

    const response = await request(app).get(`/api/matches/${TEST_MATCH_ID}/catchup?since=0`);
    expect(response.status).toBe(200);
    expect(response.body.recap.text).toContain('While you were away');
    expect(response.body.recap.facts.balls).toBe(10);
    expect(response.body.recap.source).toBe('template');
  });

  it('returns no recap when the fan is up to date', async () => {
    for (let i = 0; i < 10; i += 1) await simulator.bowlOne();
    const response = await request(app).get(`/api/matches/${TEST_MATCH_ID}/catchup?since=8`);
    expect(response.body.recap).toBeNull();
  });

  it('rejects a bad `since`', async () => {
    const response = await request(app).get(`/api/matches/${TEST_MATCH_ID}/catchup?since=abc`);
    expect(response.status).toBe(400);
  });

  it('sends the recap on the socket, after the replayed balls', async () => {
    for (let i = 0; i < 9 + 1; i += 1) await simulator.bowlOne();

    const received: { type: string; seq?: number }[] = [];
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=${TEST_MATCH_ID}&since=0`);
    socket.on('message', (raw) => received.push(JSON.parse(String(raw))));
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve());
      socket.once('error', reject);
    });

    const deadline = Date.now() + 5_000;
    while (!received.some((message) => message.type === 'catchup')) {
      if (Date.now() > deadline) throw new Error('no catchup message arrived');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    const lastBallIndex = received.map((m) => m.type).lastIndexOf('ball');
    const catchupIndex = received.findIndex((m) => m.type === 'catchup');
    expect(lastBallIndex).toBeGreaterThanOrEqual(0);
    expect(catchupIndex).toBeGreaterThan(lastBallIndex);

    const recap = received[catchupIndex] as unknown as { text: string; toSeq: number };
    expect(recap.text).toContain('While you were away');
    expect(recap.toSeq).toBe(10);

    socket.close();
  });

  it('sends no recap to a client that missed only a few balls', async () => {
    for (let i = 0; i < 10; i += 1) await simulator.bowlOne();

    const received: { type: string }[] = [];
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=${TEST_MATCH_ID}&since=7`);
    socket.on('message', (raw) => received.push(JSON.parse(String(raw))));
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve());
      socket.once('error', reject);
    });

    // Long enough for a recap to have arrived if one were coming.
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(received.some((message) => message.type === 'synced')).toBe(true);
    expect(received.some((message) => message.type === 'catchup')).toBe(false);

    socket.close();
  });
});
