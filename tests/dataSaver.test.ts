import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { createApp } from '../src/app.js';
import { attachWebSocketServer } from '../src/ws/server.js';
import { clearDb, closeTestDb, useTestDb } from './helpers/db.js';
import { seedMatch, TEST_MATCH_ID } from './helpers/match.js';
import { Simulator } from '../src/sim/simulator.js';
import { Hub, hub, LITE_THROTTLE_MS } from '../src/ws/hub.js';
import { loadRoster, clearRoster, rosterLookup } from '../src/ws/roster.js';
import {
  decodeLiteBall,
  toLiteBall,
  toLite,
  type LiteBallMessage,
} from '../src/ws/lite.js';
import { AWAY_TEAM, HOME_TEAM } from '../src/sim/teams.js';
import { Ball, toBallPayload } from '../src/models/ball.js';
import type { BallMessage } from '../src/ws/messages.js';

let server: http.Server;
let port: number;
let simulator: Simulator;

const TEAMS: [string, string] = [HOME_TEAM.name, AWAY_TEAM.name];
const ROSTER = [...HOME_TEAM.players, ...AWAY_TEAM.players];

function fakeSocket() {
  const sent: string[] = [];
  return {
    readyState: 1,
    send: (data: unknown) => sent.push(String(data)),
    close: () => undefined,
    sent,
  };
}

/** Collects what one socket receives, in order. */
class ModeClient {
  readonly raw: string[] = [];
  readonly messages: Record<string, unknown>[] = [];
  readonly balls: number[] = [];
  private readonly socket: WebSocket;

  constructor(query: string) {
    this.socket = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=${TEST_MATCH_ID}&${query}`);
    this.socket.on('message', (data) => {
      const text = String(data);
      this.raw.push(text);
      const message = JSON.parse(text) as Record<string, unknown>;
      this.messages.push(message);
      if (message['type'] === 'ball' && typeof message['seq'] === 'number') {
        this.balls.push(message['seq'] as number);
      }
    });
  }

  open(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.socket.once('open', () => resolve());
      this.socket.once('error', reject);
    });
  }

  async waitForBalls(count: number, timeoutMs = 5_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (this.balls.length < count) {
      if (Date.now() > deadline) {
        throw new Error(`timed out: wanted ${count} balls, received ${this.balls.length}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  async waitFor(type: string, timeoutMs = 5_000): Promise<Record<string, unknown>> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = this.messages.find((message) => message['type'] === type);
      if (found) return found;
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${type}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  ballMessages(): LiteBallMessage[] {
    return this.messages.filter((m) => m['type'] === 'ball') as unknown as LiteBallMessage[];
  }

  bytes(): number {
    return this.raw.reduce((total, text) => total + Buffer.byteLength(text), 0);
  }

  close(): Promise<void> {
    return new Promise((resolve) => {
      if (this.socket.readyState === WebSocket.CLOSED) {
        resolve();
        return;
      }
      this.socket.once('close', () => resolve());
      this.socket.close();
    });
  }
}

beforeAll(async () => {
  await useTestDb();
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
  clearRoster();
  await seedMatch();
  simulator = new Simulator(TEST_MATCH_ID, 20);
  await simulator.init();
});

async function bowl(count: number): Promise<void> {
  for (let i = 0; i < count; i += 1) await simulator.bowlOne();
}

describe('the compact encoding', () => {
  it('keeps the contract fields and drops everything else', async () => {
    await bowl(1);
    const stored = await Ball.findOne({ matchId: TEST_MATCH_ID, seq: 1 }).lean();
    const full: BallMessage = {
      type: 'ball',
      seq: 1,
      matchId: TEST_MATCH_ID,
      ball: toBallPayload(stored as never),
    };

    await loadRoster(TEST_MATCH_ID);
    const lite = toLiteBall(full, rosterLookup(TEST_MATCH_ID));

    expect(lite.type).toBe('ball');
    expect(Number.isInteger(lite.seq)).toBe(true);
    expect(lite.seq).toBe(1);
    // Players travel as a position in the squad list, not as a name.
    expect(typeof lite.bt).toBe('number');
    expect(ROSTER[lite.bt as number]).toBe(full.ball.batter);
  });

  it('decodes back to the same ball the normal format carries', async () => {
    await bowl(24);
    await loadRoster(TEST_MATCH_ID);
    const lookup = rosterLookup(TEST_MATCH_ID);
    const stored = await Ball.find({ matchId: TEST_MATCH_ID }).sort({ seq: 1 }).lean();

    for (const doc of stored) {
      const payload = toBallPayload(doc);
      const full: BallMessage = { type: 'ball', seq: payload.seq, matchId: TEST_MATCH_ID, ball: payload };
      const decoded = decodeLiteBall(toLiteBall(full, lookup), {
        matchId: TEST_MATCH_ID,
        roster: ROSTER,
        teams: TEAMS,
      });

      expect(decoded.seq).toBe(full.seq);
      expect(decoded.ball.score).toEqual(full.ball.score);
      expect(decoded.ball.batter).toBe(full.ball.batter);
      expect(decoded.ball.nonStriker).toBe(full.ball.nonStriker);
      expect(decoded.ball.bowler).toBe(full.ball.bowler);
      expect(decoded.ball.extras).toEqual(full.ball.extras);
      expect(decoded.ball.wicket).toEqual(full.ball.wicket);
      expect(decoded.ball.isLegal).toBe(full.ball.isLegal);
      expect(decoded.ball.over).toBe(full.ball.over);
      expect(decoded.ball.ballInOver).toBe(full.ball.ballInOver);
      expect(decoded.ball.battingTeam).toBe(full.ball.battingTeam);
      expect(decoded.ball.timestamp).toBe(full.ball.timestamp);
    }
  });

  it('falls back to the player name when the roster is unknown', async () => {
    await bowl(1);
    const stored = await Ball.findOne({ matchId: TEST_MATCH_ID, seq: 1 }).lean();
    const payload = toBallPayload(stored as never);
    const full: BallMessage = { type: 'ball', seq: 1, matchId: TEST_MATCH_ID, ball: payload };

    // No roster loaded for this match id.
    const lite = toLiteBall(full, rosterLookup('unknown-match'));
    expect(typeof lite.bt).toBe('string');
    const decoded = decodeLiteBall(lite, { matchId: TEST_MATCH_ID, roster: [], teams: TEAMS });
    expect(decoded.ball.batter).toBe(payload.batter);
  });

  it('is at least half the size over a sample of 120 balls', async () => {
    await bowl(120);
    await loadRoster(TEST_MATCH_ID);
    const lookup = rosterLookup(TEST_MATCH_ID);
    const stored = await Ball.find({ matchId: TEST_MATCH_ID }).sort({ seq: 1 }).limit(120).lean();
    expect(stored).toHaveLength(120);

    let fullBytes = 0;
    let liteBytes = 0;
    for (const doc of stored) {
      const payload = toBallPayload(doc);
      const full: BallMessage = { type: 'ball', seq: payload.seq, matchId: TEST_MATCH_ID, ball: payload };
      fullBytes += Buffer.byteLength(JSON.stringify(full));
      liteBytes += Buffer.byteLength(JSON.stringify(toLiteBall(full, lookup)));
    }

    const savedPct = ((fullBytes - liteBytes) / fullBytes) * 100;
    // Printed so the figure in the README can be checked against a real run.
    console.log(
      `[data saver] 120 balls: full ${fullBytes} bytes, lite ${liteBytes} bytes, saved ${savedPct.toFixed(1)}% (${(fullBytes / 120).toFixed(0)} vs ${(liteBytes / 120).toFixed(0)} bytes a ball)`,
    );
    expect(savedPct).toBeGreaterThanOrEqual(50);
  });

  it('drops commentary that is not a wicket or a boundary', () => {
    const quiet = toLite(
      {
        type: 'commentary',
        matchId: TEST_MATCH_ID,
        ballSeq: 4,
        text: 'no run',
        source: 'template',
        lang: 'en',
        notable: false,
      },
      (name) => name,
    );
    expect(quiet).toBeNull();

    const boundary = toLite(
      {
        type: 'commentary',
        matchId: TEST_MATCH_ID,
        ballSeq: 5,
        text: 'FOUR',
        source: 'template',
        lang: 'en',
        notable: true,
      },
      (name) => name,
    );
    expect(boundary).toMatchObject({ type: 'commentary', ballSeq: 5, text: 'FOUR' });
  });

  it('shortens a win probability reading', () => {
    const lite = toLite(
      {
        type: 'win_probability',
        seq: 9,
        matchId: TEST_MATCH_ID,
        battingTeamPct: 61,
        bowlingTeamPct: 39,
        innings: 1,
        over: 1,
        ballInOver: 3,
        battingTeam: HOME_TEAM.name,
      },
      (name) => name,
    );
    expect(lite).toEqual({ type: 'win_probability', seq: 9, pc: 61, i: 1 });
  });
});

describe('throttling in Data Saver mode', () => {
  it('lets one chat message through every five seconds', () => {
    const localHub = new Hub();
    const socket = fakeSocket();
    const client = localHub.register(socket as never, TEST_MATCH_ID, 0, { mode: 'lite' });
    localHub.goLive(client, []);

    const chat = (id: string) =>
      localHub.broadcastEvent(TEST_MATCH_ID, {
        type: 'chat',
        matchId: TEST_MATCH_ID,
        message: { id, userId: 'u', userName: 'Fan', text: 'hi', createdAt: '2026-01-01' },
      });

    expect(chat('1')).toBe(1);
    expect(chat('2')).toBe(0);
    expect(chat('3')).toBe(0);
    expect(socket.sent).toHaveLength(1);

    // Move the window on.
    client.throttledAt['chat'] = Date.now() - LITE_THROTTLE_MS - 1;
    expect(chat('4')).toBe(1);
  });

  it('does not throttle a normal client', () => {
    const localHub = new Hub();
    const socket = fakeSocket();
    const client = localHub.register(socket as never, TEST_MATCH_ID, 0);
    localHub.goLive(client, []);

    for (let i = 0; i < 4; i += 1) {
      localHub.broadcastEvent(TEST_MATCH_ID, {
        type: 'leaderboard',
        matchId: TEST_MATCH_ID,
        entries: [],
      });
    }
    expect(socket.sent).toHaveLength(4);
  });
});

describe('a Data Saver socket end to end', () => {
  it('still sends type ball with an increasing integer seq', async () => {
    const client = new ModeClient('since=0&mode=lite');
    await client.open();
    await client.waitFor('synced');

    await bowl(5);
    await client.waitForBalls(5);

    expect(client.balls).toEqual([1, 2, 3, 4, 5]);
    for (const message of client.ballMessages()) {
      expect(message.type).toBe('ball');
      expect(Number.isInteger(message.seq)).toBe(true);
    }
    await client.close();
  });

  it('hands the squad list over once, in the hello message', async () => {
    const client = new ModeClient('since=0&mode=lite');
    await client.open();
    const hello = await client.waitFor('hello');
    expect(hello['mode']).toBe('lite');
    expect((hello['roster'] as string[]).slice(0, 2)).toEqual(HOME_TEAM.players.slice(0, 2));
    expect(hello['teams']).toEqual(TEAMS);
    await client.close();
  });

  it('replays missed balls in the compact format', async () => {
    await bowl(5);

    const client = new ModeClient('since=2&mode=lite');
    await client.open();
    await client.waitForBalls(3);

    expect(client.balls).toEqual([3, 4, 5]);
    for (const message of client.ballMessages()) {
      expect(message.rp).toBe(1);
    }

    const decoded = client.ballMessages().map((lite) =>
      decodeLiteBall(lite, { matchId: TEST_MATCH_ID, roster: ROSTER, teams: TEAMS }),
    );
    expect(decoded.map((m) => m.seq)).toEqual([3, 4, 5]);
    const stored = await Ball.find({ matchId: TEST_MATCH_ID, seq: { $gt: 2 } })
      .sort({ seq: 1 })
      .lean();
    expect(decoded.map((m) => m.ball.score)).toEqual(
      stored.map((doc) => toBallPayload(doc).score),
    );

    await client.close();
  });

  it('sends the same balls as a normal client, in far fewer bytes', async () => {
    const full = new ModeClient('since=0');
    const lite = new ModeClient('since=0&mode=lite');
    await Promise.all([full.open(), lite.open()]);
    await Promise.all([full.waitFor('synced'), lite.waitFor('synced')]);

    await bowl(18);
    await Promise.all([full.waitForBalls(18), lite.waitForBalls(18)]);
    // Let the commentary and readings that follow each ball arrive.
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(lite.balls).toEqual(full.balls);
    expect(lite.bytes()).toBeLessThan(full.bytes() / 2);
    console.log(
      `[data saver] live socket over 18 balls: full ${full.bytes()} bytes, lite ${lite.bytes()} bytes`,
    );

    await Promise.all([full.close(), lite.close()]);
  });

  it('reports how much has been saved', async () => {
    const client = new ModeClient('since=0&mode=lite');
    await client.open();
    await client.waitFor('synced');
    await bowl(3);
    await client.waitForBalls(3);

    const live = hub.clients(TEST_MATCH_ID).find((c) => c.mode === 'lite');
    expect(live).toBeTruthy();
    const usage = hub.usage(live!);
    expect(usage.sent).toBeGreaterThan(0);
    expect(usage.full).toBeGreaterThan(usage.sent);
    expect(usage.savedPct).toBeGreaterThan(40);

    await client.close();
  });
});
