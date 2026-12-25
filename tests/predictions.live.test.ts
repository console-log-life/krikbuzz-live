import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { attachWebSocketServer } from '../src/ws/server.js';
import { clearDb, closeTestDb, useTestDb } from './helpers/db.js';
import { bearer, makeUser } from './helpers/auth.js';
import { seedMatch, TEST_MATCH_ID } from './helpers/match.js';
import { Simulator } from '../src/sim/simulator.js';
import { Prediction } from '../src/models/prediction.js';
import { BUCKETS, type Bucket } from '../src/core/predictions.js';

/** The same seeded generator the simulator tests use, so the over is fixed. */
function seededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The whole prediction journey, against a running server and a live socket:
 * three fans predict the over that is about to start, a second prediction from
 * the same fan is refused, the first ball of that over locks it, and when the
 * over ends the leaderboard arrives over the WebSocket with the points the rule
 * says — 10 for the bucket that came up, 3 for the one next to it, 0 beyond.
 *
 * The over is bowled by the real simulator with a seeded sequence, so which
 * bucket comes up is decided by the match rather than by the test, and the
 * expected points are derived from the bucket the over actually produced.
 */

let server: http.Server;
let port: number;
let app: ReturnType<typeof createApp>;

/** Records every message the fan's page would have received. */
class TestClient {
  readonly messages: Record<string, unknown>[] = [];
  private readonly socket: WebSocket;

  constructor() {
    this.socket = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=${TEST_MATCH_ID}&since=0`);
    this.socket.on('message', (raw) => {
      this.messages.push(JSON.parse(raw.toString()) as Record<string, unknown>);
    });
  }

  async open(): Promise<void> {
    if (this.socket.readyState === WebSocket.OPEN) return;
    await new Promise((resolve, reject) => {
      this.socket.once('open', resolve);
      this.socket.once('error', reject);
    });
  }

  of(type: string): Record<string, unknown>[] {
    return this.messages.filter((message) => message['type'] === type);
  }

  close(): void {
    this.socket.close();
  }
}

/** The buckets either side of this one; everything else scores nothing. */
function neighbours(bucket: Bucket): Bucket[] {
  const at = BUCKETS.indexOf(bucket);
  return [BUCKETS[at - 1], BUCKETS[at + 1]].filter(Boolean) as Bucket[];
}

beforeAll(async () => {
  await useTestDb();
  app = createApp();
  server = http.createServer(app);
  attachWebSocketServer(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closeTestDb();
});

beforeEach(async () => {
  await clearDb();
  await seedMatch();
});

describe('a prediction from the fan to the leaderboard', () => {
  it('locks on the first ball, pays 10 and 3, and pushes the new board live', async () => {
    const fans = await Promise.all([makeUser('fan'), makeUser('fan'), makeUser('fan')]);
    const predict = (token: string, bucket: string) =>
      request(app)
        .post(`/api/matches/${TEST_MATCH_ID}/predictions`)
        .set('Authorization', bearer(token))
        .send({ innings: 1, over: 0, bucket });

    // One fan per bucket, so whichever bucket the over produces, the board has
    // to show an exact hit, a neighbour and a miss.
    for (const [index, bucket] of BUCKETS.entries()) {
      const response = await predict(fans[index]!.token, bucket);
      expect(response.status).toBe(201);
      expect(response.body.prediction).toMatchObject({ innings: 1, over: 0, bucket, points: 0, scored: false });
    }

    // One prediction per fan per over.
    const again = await predict(fans[0]!.token, '11+');
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('prediction_exists');
    expect(await Prediction.countDocuments({ over: 0 })).toBe(3);

    const client = new TestClient();
    await client.open();

    // The real simulator bowls over 0. Its first ball locks the over, and the
    // last one settles it.
    const simulator = new Simulator(TEST_MATCH_ID, 20, seededRng(8));
    await simulator.init();
    for (let ball = 0; ball < 12 && client.of('over_end').length === 0; ball += 1) {
      await simulator.bowlOne();
      // The commentary and readings that follow a ball are not awaited by the
      // ball itself, so give them a moment to arrive.
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    // Locked from the first ball: a fan who had not predicted this over cannot
    // get in now, and the three that were in before the ball are untouched.
    const latecomer = await makeUser('fan');
    const late = await predict(latecomer.token, '0-5');
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('over_locked');
    expect(await Prediction.countDocuments({ over: 0 })).toBe(3);

    // What the over actually went for, as the fans were told.
    const overEnd = client.of('over_end')[0];
    expect(overEnd).toBeDefined();
    const actual = overEnd!['bucket'] as Bucket;
    expect(BUCKETS).toContain(actual);

    // The leaderboard arrived on the socket, without the page asking for it.
    const pushed = client.of('leaderboard');
    expect(pushed.length).toBeGreaterThan(0);
    const entries = pushed.at(-1)!['entries'] as { userId: string; points: number }[];
    expect(entries).toHaveLength(3);

    const pointsFor = (index: number): number =>
      entries.find((entry) => entry.userId === fans[index]!.id)?.points ?? -1;

    for (const [index, bucket] of BUCKETS.entries()) {
      const expected = bucket === actual ? 10 : neighbours(actual).includes(bucket) ? 3 : 0;
      expect({ bucket, points: pointsFor(index) }).toEqual({ bucket, points: expected });
    }

    // Exactly one fan called it, and the board is sorted by points.
    expect(entries.filter((entry) => entry.points === 10)).toHaveLength(1);
    expect([...entries].sort((a, b) => b.points - a.points)).toEqual(entries);

    // And the endpoint agrees with what went out over the socket.
    const served = await request(app).get(`/api/matches/${TEST_MATCH_ID}/leaderboard`);
    expect(served.status).toBe(200);
    expect(served.body.leaderboard.map((row: { points: number }) => row.points)).toEqual(
      entries.map((entry) => entry.points),
    );

    client.close();
  }, 30_000);
});
