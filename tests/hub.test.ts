import { describe, expect, it } from 'vitest';
import { Hub } from '../src/ws/hub.js';
import type { BallMessage } from '../src/ws/messages.js';

/** Just enough of a socket for the hub: an OPEN readyState and a send buffer. */
function fakeSocket() {
  const sent: string[] = [];
  return {
    readyState: 1,
    send: (data: unknown) => sent.push(String(data)),
    close: () => undefined,
    sent,
    messages: () => sent.map((raw) => JSON.parse(raw) as BallMessage),
  };
}

function ball(seq: number, matchId = 'demo'): BallMessage {
  return {
    type: 'ball',
    seq,
    matchId,
    ball: { seq, matchId } as BallMessage['ball'],
  };
}

describe('Hub', () => {
  it('buffers live balls while a socket is still catching up', () => {
    const hub = new Hub();
    const socket = fakeSocket();
    const client = hub.register(socket as never, 'demo', 0);

    hub.broadcastBall(ball(4));
    hub.broadcastBall(ball(5));

    // Nothing is written until the replay is done.
    expect(socket.sent).toHaveLength(0);
    expect(client.buffer.map((message) => message.seq)).toEqual([4, 5]);
  });

  it('replays, flushes the buffer and skips balls already sent', () => {
    const hub = new Hub();
    const socket = fakeSocket();
    const client = hub.register(socket as never, 'demo', 0);

    // Balls 4 and 5 arrive live while the replay of 1-5 is being read.
    hub.broadcastBall(ball(4));
    hub.broadcastBall(ball(5));

    hub.goLive(client, [ball(1), ball(2), ball(3), ball(4), ball(5)]);

    const seqs = socket.messages().map((message) => message.seq);
    expect(seqs).toEqual([1, 2, 3, 4, 5]);
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(client.state).toBe('live');
    expect(client.lastSentSeq).toBe(5);
  });

  it('never sends a ball twice, in any arrival order', () => {
    const hub = new Hub();
    const socket = fakeSocket();
    const client = hub.register(socket as never, 'demo', 0);

    hub.broadcastBall(ball(3));
    hub.goLive(client, [ball(1), ball(2), ball(3)]);
    // A repeat of an older ball, and one that arrived out of order.
    hub.broadcastBall(ball(3));
    hub.broadcastBall(ball(2));
    hub.broadcastBall(ball(4));

    expect(socket.messages().map((message) => message.seq)).toEqual([1, 2, 3, 4]);
  });

  it('starts a reconnecting socket from `since`, not from the beginning', () => {
    const hub = new Hub();
    const socket = fakeSocket();
    const client = hub.register(socket as never, 'demo', 10);

    expect(client.lastSentSeq).toBe(10);
    hub.broadcastBall(ball(9));
    hub.goLive(client, [ball(11), ball(12)]);

    expect(socket.messages().map((message) => message.seq)).toEqual([11, 12]);
  });

  it('keeps each match separate', () => {
    const hub = new Hub();
    const demo = fakeSocket();
    const other = fakeSocket();
    const demoClient = hub.register(demo as never, 'demo', 0);
    const otherClient = hub.register(other as never, 'other', 0);
    hub.goLive(demoClient, []);
    hub.goLive(otherClient, []);

    hub.broadcastBall(ball(1, 'demo'));

    expect(demo.messages().map((m) => m.seq)).toEqual([1]);
    expect(other.sent).toHaveLength(0);
    expect(hub.countFor('demo')).toBe(1);
    expect(hub.totalClients()).toBe(2);
  });

  it('stops delivering to a socket once it is unregistered', () => {
    const hub = new Hub();
    const socket = fakeSocket();
    const client = hub.register(socket as never, 'demo', 0);
    hub.goLive(client, []);
    hub.unregister(client);

    hub.broadcastBall(ball(1));
    expect(socket.sent).toHaveLength(0);
    expect(hub.countFor('demo')).toBe(0);
  });

  it('does not write to a socket that is no longer open', () => {
    const hub = new Hub();
    const socket = fakeSocket();
    socket.readyState = 3; // CLOSED
    const client = hub.register(socket as never, 'demo', 0);
    hub.goLive(client, [ball(1)]);

    expect(socket.sent).toHaveLength(0);
    expect(client.lastSentSeq).toBe(0);
  });
});

describe('backpressure', () => {
  /** A socket that reports a queue and remembers how it was closed. */
  function slowSocket(bufferedAmount: number) {
    const sent: string[] = [];
    const closed: { code?: number; reason?: string } = {};
    return {
      readyState: 1,
      bufferedAmount,
      send: (data: unknown) => sent.push(String(data)),
      close: (code?: number, reason?: string) => {
        closed.code = code;
        closed.reason = reason;
      },
      sent,
      closed,
    };
  }

  it('drops a socket that has stopped reading instead of queueing for it', () => {
    const hub = new Hub();
    const healthy = fakeSocket();
    const stalled = slowSocket(2 * 1024 * 1024);

    const live = hub.register(healthy as never, 'demo', 0);
    const stuck = hub.register(stalled as never, 'demo', 0);
    hub.goLive(live, []);
    hub.goLive(stuck, []);

    const delivered = hub.broadcastBall(ball(1));

    // The fan who is keeping up gets the ball; the one who is not is closed
    // with 1013 and will replay from its own `since` when it comes back.
    expect(delivered).toBe(1);
    expect(healthy.messages()).toHaveLength(1);
    expect(stalled.sent).toHaveLength(0);
    expect(stalled.closed.code).toBe(1013);
    expect(hub.countFor('demo')).toBe(1);
  });

  it('keeps a socket with a small queue', () => {
    const hub = new Hub();
    const socket = slowSocket(16 * 1024);
    const client = hub.register(socket as never, 'demo', 0);
    hub.goLive(client, []);

    expect(hub.broadcastBall(ball(1))).toBe(1);
    expect(socket.closed.code).toBeUndefined();
    expect(hub.countFor('demo')).toBe(1);
  });
});
