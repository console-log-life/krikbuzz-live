import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { createApp } from '../src/app.js';
import { attachWebSocketServer } from '../src/ws/server.js';
import { clearDb, closeTestDb, useTestDb } from './helpers/db.js';
import { seedMatch, TEST_MATCH_ID } from './helpers/match.js';
import { Simulator } from '../src/sim/simulator.js';
import { hub } from '../src/ws/hub.js';

let server: http.Server;
let port: number;
let simulator: Simulator;

interface Received {
  type: string;
  seq?: number;
  ballSeq?: number;
}

/** A test client that records every ball it is sent, in arrival order. */
class TestClient {
  readonly balls: number[] = [];
  readonly messages: Received[] = [];
  private readonly socket: WebSocket;

  constructor(since: number) {
    this.socket = new WebSocket(
      `ws://127.0.0.1:${port}/ws?matchId=${TEST_MATCH_ID}&since=${since}`,
    );
    this.socket.on('message', (raw) => {
      const message = JSON.parse(String(raw)) as Received;
      this.messages.push(message);
      if (message.type === 'ball' && typeof message.seq === 'number') this.balls.push(message.seq);
    });
  }

  open(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.socket.once('open', () => resolve());
      this.socket.once('error', reject);
    });
  }

  /** Waits until `count` balls have arrived, or fails after `timeoutMs`. */
  async waitForBalls(count: number, timeoutMs = 5_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (this.balls.length < count) {
      if (Date.now() > deadline) {
        throw new Error(`timed out waiting for ${count} balls, received ${this.balls.length}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  async waitFor(type: string, timeoutMs = 5_000): Promise<Received> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = this.messages.find((message) => message.type === type);
      if (found) return found;
      if (Date.now() > deadline) throw new Error(`timed out waiting for a ${type} message`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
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
  await seedMatch();
  simulator = new Simulator(TEST_MATCH_ID, 20);
  await simulator.init();
});

async function bowl(count: number): Promise<number[]> {
  const seqs: number[] = [];
  for (let i = 0; i < count; i += 1) seqs.push(await simulator.bowlOne());
  return seqs;
}

describe('WebSocket feed', () => {
  it('delivers live balls with a strictly increasing seq', async () => {
    const client = new TestClient(0);
    await client.open();
    await client.waitFor('synced');

    await bowl(4);
    await client.waitForBalls(4);

    expect(client.balls).toEqual([1, 2, 3, 4]);
    await client.close();
  });

  it('replays missed balls on connect when `since` is behind', async () => {
    await bowl(5);

    const client = new TestClient(2);
    await client.open();
    await client.waitForBalls(3);

    expect(client.balls).toEqual([3, 4, 5]);
    await client.close();
  });

  it('sends nothing but a sync when the client is already up to date', async () => {
    await bowl(3);

    const client = new TestClient(3);
    await client.open();
    const synced = await client.waitFor('synced');

    expect(synced).toMatchObject({ lastSeq: 3, replayed: 0 });
    expect(client.balls).toEqual([]);
    await client.close();
  });

  it('gives a reconnecting fan every missed ball, in order and only once', async () => {
    // Watch the first few balls live.
    const first = new TestClient(0);
    await first.open();
    await first.waitFor('synced');

    await bowl(3);
    await first.waitForBalls(3);
    expect(first.balls).toEqual([1, 2, 3]);

    // The connection drops.
    await first.close();

    // Three more balls are bowled while the fan is away.
    await bowl(3);

    // The client comes back asking for everything after the last seq it saw.
    const lastSeen = first.balls[first.balls.length - 1] as number;
    const second = new TestClient(lastSeen);
    await second.open();
    await second.waitForBalls(3);

    // And the feed continues live from there.
    await bowl(2);
    await second.waitForBalls(5);

    expect(second.balls).toEqual([4, 5, 6, 7, 8]);

    const combined = [...first.balls, ...second.balls];
    // No gaps.
    expect(combined).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    // No duplicates.
    expect(new Set(combined).size).toBe(combined.length);
    // Strictly increasing.
    for (let i = 1; i < combined.length; i += 1) {
      expect(combined[i]).toBeGreaterThan(combined[i - 1] as number);
    }

    await second.close();
  });

  it('delivers the same balls to several clients at once', async () => {
    const clients = [new TestClient(0), new TestClient(0), new TestClient(0)];
    await Promise.all(clients.map((client) => client.open()));
    await Promise.all(clients.map((client) => client.waitFor('synced')));

    await bowl(3);
    await Promise.all(clients.map((client) => client.waitForBalls(3)));

    for (const client of clients) expect(client.balls).toEqual([1, 2, 3]);
    await Promise.all(clients.map((client) => client.close()));
  });

  it('advances the feed position on ball messages only', async () => {
    const client = new TestClient(0);
    await client.open();
    await client.waitFor('synced');
    await bowl(3);
    await client.waitForBalls(3);
    // Long enough for the readings and commentary that follow a ball to arrive.
    await new Promise((resolve) => setTimeout(resolve, 400));

    // Messages that do not describe one delivery never carry a seq at all, so a
    // client cannot mistake any of them for progress through the feed.
    const positionless = ['hello', 'synced', 'chat', 'leaderboard', 'over_end', 'innings_summary', 'catchup', 'data_usage'];
    for (const message of client.messages) {
      if (positionless.includes(message.type)) {
        expect(message.seq).toBeUndefined();
      }
    }

    // A win probability reading refers to a ball that has already been delivered,
    // so it can only ever look backwards.
    const readings = client.messages.filter((message) => message.type === 'win_probability');
    expect(readings.length).toBeGreaterThan(0);
    for (const reading of readings) {
      expect(typeof reading.seq).toBe('number');
      expect(client.balls).toContain(reading.seq as number);
    }

    // Commentary points at its ball through ballSeq, not seq.
    for (const message of client.messages) {
      if (message.type === 'commentary') expect(message.seq).toBeUndefined();
    }

    await client.close();
  });
});
