import type { WebSocket } from 'ws';
import { logger } from '../util/logger.js';
import type { Lang } from '../features/commentaryTemplates.js';
import { metrics } from '../services/metrics.js';
import type { BallMessage, CommentaryMessage, ServerMessage } from './messages.js';
import { toLite, type PlayerRef } from './lite.js';
import { rosterLookup } from './roster.js';

export type ClientState = 'catching_up' | 'live';
export type ClientMode = 'full' | 'lite';

/** Chat and leaderboard updates are coalesced this far apart in Data Saver mode. */
export const LITE_THROTTLE_MS = 5_000;

/**
 * How much unwritten data a socket may hold before it is treated as a dead
 * consumer. Half a megabyte is around a thousand balls: not a network hiccup,
 * a client that has stopped reading. It is closed with 1013 ("try again
 * later") rather than skipped, because skipping a ball while delivering the
 * next one would leave a silent gap; a reconnect replays from its own `since`
 * instead, which is the contract everything else here relies on.
 */
export const SLOW_SOCKET_BYTES = 512 * 1024;

export interface HubClient {
  id: string;
  socket: WebSocket;
  matchId: string;
  state: ClientState;
  /** Highest ball seq this socket has been sent. Guards order and duplicates. */
  lastSentSeq: number;
  /** Live balls that arrived while the database replay was still running. */
  buffer: BallMessage[];
  isAlive: boolean;
  connectedAt: number;
  /** The signed-in fan on this socket, when it sent a token. */
  userId: string | null;
  /** The language this fan reads commentary in. */
  lang: Lang;
  /** 'lite' sends the compact payload; 'full' is the normal format. */
  mode: ClientMode;
  /** Bytes actually written to this socket. */
  bytesSent: number;
  /** What the same messages would have cost in the normal format. */
  bytesFull: number;
  /** Last time a throttled message type was allowed through, in lite mode. */
  throttledAt: Record<string, number>;
}

/**
 * One message, encoded once.
 *
 * `ws` converts a string argument to UTF-8 bytes on every `send`, so a ball
 * going to a thousand sockets was encoded a thousand times. Encoding it here
 * instead and handing the same buffer to every socket (as a text frame, so the
 * wire format is unchanged) turns that into one encode a ball per format.
 */
interface Frame {
  data: Buffer;
  bytes: number;
}

function frameOf(json: string): Frame {
  const data = Buffer.from(json, 'utf8');
  return { data, bytes: data.length };
}

export interface RegisterOptions {
  lang?: Lang;
  mode?: ClientMode;
  userId?: string | null;
}

let clientCounter = 0;

/** Message types a Data Saver client receives at most once every few seconds. */
const THROTTLED_TYPES = new Set(['chat', 'leaderboard', 'pulse', 'league_leaderboard']);

/**
 * One in-process registry of sockets per match.
 *
 * The reconnect contract: a socket is registered before its replay starts, so
 * balls produced during the replay are buffered rather than lost. Once the
 * replay has been written, the buffer is flushed (skipping anything already
 * sent) and the socket goes live. `lastSentSeq` makes every send idempotent, so
 * a ball is never delivered twice or out of order.
 *
 * A ball is serialised once per output format, not once per socket, so adding
 * Data Saver mode costs at most one extra `JSON.stringify` for a whole match.
 */
export class Hub {
  private readonly rooms = new Map<string, Set<HubClient>>();

  register(
    socket: WebSocket,
    matchId: string,
    since: number,
    options: RegisterOptions = {},
  ): HubClient {
    const client: HubClient = {
      id: `c${++clientCounter}`,
      socket,
      matchId,
      state: 'catching_up',
      lastSentSeq: Number.isFinite(since) && since > 0 ? Math.floor(since) : 0,
      buffer: [],
      isAlive: true,
      connectedAt: Date.now(),
      userId: options.userId ?? null,
      lang: options.lang ?? 'en',
      mode: options.mode ?? 'full',
      bytesSent: 0,
      bytesFull: 0,
      throttledAt: {},
    };
    let room = this.rooms.get(matchId);
    if (!room) {
      room = new Set();
      this.rooms.set(matchId, room);
    }
    room.add(client);
    return client;
  }

  unregister(client: HubClient): void {
    const room = this.rooms.get(client.matchId);
    if (!room) return;
    room.delete(client);
    if (room.size === 0) this.rooms.delete(client.matchId);
  }

  clients(matchId: string): HubClient[] {
    return [...(this.rooms.get(matchId) ?? [])];
  }

  countFor(matchId: string): number {
    return this.rooms.get(matchId)?.size ?? 0;
  }

  totalClients(): number {
    let total = 0;
    for (const room of this.rooms.values()) total += room.size;
    return total;
  }

  matches(): string[] {
    return [...this.rooms.keys()];
  }

  /** The signed-in fans watching this match on this instance. */
  connectedUserIds(matchId: string): string[] {
    const ids = new Set<string>();
    for (const client of this.rooms.get(matchId) ?? []) {
      if (client.userId) ids.add(client.userId);
    }
    return [...ids];
  }

  /**
   * Sends one message only to the sockets of the given fans.
   *
   * Used for private leagues: the standings of a league go to its members and
   * to nobody else, and a fan who is not connected simply does not receive it.
   */
  sendToUsers(matchId: string, userIds: readonly string[], message: ServerMessage): number {
    const room = this.rooms.get(matchId);
    if (!room || userIds.length === 0) return 0;
    const wanted = new Set(userIds);

    let delivered = 0;
    for (const client of room) {
      if (!client.userId || !wanted.has(client.userId)) continue;
      if (client.mode === 'lite' && !this.allowThrottled(client, message.type)) continue;
      if (this.send(client, message)) delivered += 1;
    }
    return delivered;
  }

  /** The languages connected fans of this match are actually reading. */
  activeLanguages(matchId: string): Lang[] {
    const languages = new Set<Lang>();
    for (const client of this.rooms.get(matchId) ?? []) languages.add(client.lang);
    return [...languages];
  }

  /**
   * Sends one ball to every socket watching the match. Sockets still catching up
   * buffer it; live sockets receive it immediately, at most once.
   */
  broadcastBall(message: BallMessage): number {
    const room = this.rooms.get(message.matchId);
    if (!room) return 0;

    const startedAt = performance.now();
    let full: Frame | null = null;
    let lite: Frame | null = null;
    let delivered = 0;

    for (const client of room) {
      if (client.state === 'catching_up') {
        client.buffer.push(message);
        continue;
      }
      if (message.seq <= client.lastSentSeq) continue;

      full ??= frameOf(JSON.stringify(message));
      if (client.mode === 'lite') {
        lite ??= frameOf(JSON.stringify(toLite(message, rosterLookup(message.matchId))));
      }
      const frame = client.mode === 'lite' ? (lite as Frame) : full;

      if (this.write(client, frame, full.bytes)) {
        client.lastSentSeq = message.seq;
        delivered += 1;
      }
    }
    metrics.recordBall(message.seq, performance.now() - startedAt, delivered);
    return delivered;
  }

  /** Fan-out for everything that is not a ball; these carry no feed position. */
  broadcastEvent(matchId: string, message: ServerMessage): number {
    const room = this.rooms.get(matchId);
    if (!room) return 0;

    let full: Frame | null = null;
    let lite: Frame | null | undefined;
    let delivered = 0;

    for (const client of room) {
      full ??= frameOf(JSON.stringify(message));

      if (client.mode === 'lite') {
        if (!this.allowThrottled(client, message.type)) continue;
        if (lite === undefined) {
          const compact = toLite(message, rosterLookup(matchId));
          lite = compact === null ? null : frameOf(JSON.stringify(compact));
        }
        if (lite === null) continue;
        if (this.write(client, lite, full.bytes)) delivered += 1;
        continue;
      }

      if (this.write(client, full, full.bytes)) delivered += 1;
    }
    return delivered;
  }

  /**
   * Commentary goes only to the fans reading that language. Lines are produced
   * per language, never per fan, so this is only about who receives them.
   */
  broadcastCommentary(message: CommentaryMessage): number {
    const room = this.rooms.get(message.matchId);
    if (!room) return 0;

    let full: Frame | null = null;
    let lite: Frame | null | undefined;
    let delivered = 0;

    for (const client of room) {
      if (client.lang !== message.lang) continue;
      full ??= frameOf(JSON.stringify(message));

      if (client.mode === 'lite') {
        if (lite === undefined) {
          const compact = toLite(message, rosterLookup(message.matchId));
          lite = compact === null ? null : frameOf(JSON.stringify(compact));
        }
        if (lite === null) continue;
        if (this.write(client, lite, full.bytes)) delivered += 1;
        continue;
      }

      if (this.write(client, full, full.bytes)) delivered += 1;
    }
    return delivered;
  }

  /** True when a throttled type may go out to this Data Saver client now. */
  private allowThrottled(client: HubClient, type: string): boolean {
    if (!THROTTLED_TYPES.has(type)) return true;
    const now = Date.now();
    const last = client.throttledAt[type] ?? 0;
    if (now - last < LITE_THROTTLE_MS) return false;
    client.throttledAt[type] = now;
    return true;
  }

  /**
   * Writes the replayed balls, flushes anything buffered meanwhile, and marks the
   * socket live. The flush and the state change happen in one synchronous step,
   * so no ball can slip through the gap between them.
   */
  goLive(client: HubClient, replayed: readonly BallMessage[]): { sent: number } {
    let sent = this.sendReplayChunk(client, replayed);

    const buffered = client.buffer.sort((a, b) => a.seq - b.seq);
    client.buffer = [];
    for (const message of buffered) {
      if (message.seq <= client.lastSentSeq) continue;
      if (this.send(client, message)) {
        client.lastSentSeq = message.seq;
        sent += 1;
      }
    }

    client.state = 'live';
    return { sent };
  }

  /** Appends replayed balls without ending the catch-up phase. */
  sendReplayChunk(client: HubClient, messages: readonly BallMessage[]): number {
    let sent = 0;
    for (const message of messages) {
      if (message.seq <= client.lastSentSeq) continue;
      if (this.send(client, { ...message, replay: true })) {
        client.lastSentSeq = message.seq;
        sent += 1;
      }
    }
    return sent;
  }

  /** Sends one message to one socket, in whichever format that socket asked for. */
  send(client: HubClient, message: ServerMessage): boolean {
    const full = frameOf(JSON.stringify(message));
    if (client.mode !== 'lite') return this.write(client, full, full.bytes);

    const lite = toLite(message, rosterLookup(client.matchId));
    if (lite === null) return false;
    return this.write(client, frameOf(JSON.stringify(lite)), full.bytes);
  }

  private write(client: HubClient, frame: Frame, fullBytes: number): boolean {
    // 1 === WebSocket.OPEN. Compared numerically so the hub stays testable
    // against a plain fake socket.
    if (client.socket.readyState !== 1) return false;

    // Backpressure: a socket that is not draining gets dropped rather than
    // allowed to grow a queue inside this process. See SLOW_SOCKET_BYTES.
    const buffered = client.socket.bufferedAmount ?? 0;
    if (buffered > SLOW_SOCKET_BYTES) {
      metrics.backpressureSkips += 1;
      metrics.slowSocketsClosed += 1;
      logger.warn('slow socket closed', { clientId: client.id, bufferedBytes: buffered });
      try {
        client.socket.close(1013, 'too slow; reconnect to replay');
      } catch {
        /* already going */
      }
      this.unregister(client);
      return false;
    }

    try {
      // `binary: false` keeps it a text frame even though the payload is
      // already bytes, so clients see exactly what they saw before.
      client.socket.send(frame.data, { binary: false });
      client.bytesSent += frame.bytes;
      client.bytesFull += fullBytes;
      return true;
    } catch (err) {
      metrics.sendFailures += 1;
      logger.warn('socket send failed', { clientId: client.id, error: (err as Error).message });
      return false;
    }
  }

  /** Who is connected, per match and per mode, for the operational view. */
  socketCounts(): {
    total: number;
    byMatch: Record<string, { total: number; full: number; lite: number; catchingUp: number }>;
  } {
    const byMatch: Record<string, { total: number; full: number; lite: number; catchingUp: number }> = {};
    let total = 0;
    for (const [matchId, room] of this.rooms) {
      const counts = { total: 0, full: 0, lite: 0, catchingUp: 0 };
      for (const client of room) {
        counts.total += 1;
        if (client.mode === 'lite') counts.lite += 1;
        else counts.full += 1;
        if (client.state === 'catching_up') counts.catchingUp += 1;
      }
      byMatch[matchId] = counts;
      total += counts.total;
    }
    return { total, byMatch };
  }

  /** What this socket has used, and what the normal format would have cost. */
  usage(client: HubClient): { sent: number; full: number; savedPct: number } {
    const savedPct =
      client.bytesFull > 0
        ? Math.round(((client.bytesFull - client.bytesSent) / client.bytesFull) * 1000) / 10
        : 0;
    return { sent: client.bytesSent, full: client.bytesFull, savedPct };
  }

  /**
   * Closes every socket, telling each one why first.
   *
   * The `shutdown` message and the 1012 ("service restart") close code let a
   * client reconnect deliberately with its own `since`, so a deploy costs a fan
   * a reconnect and no balls.
   */
  closeAll(reason = 'The server is restarting. Reconnecting will replay anything missed.'): void {
    for (const matchId of this.rooms.keys()) {
      for (const client of this.rooms.get(matchId) ?? []) {
        try {
          this.send(client, { type: 'shutdown', matchId, message: reason, reconnect: true });
          client.socket.close(1012, 'server restarting');
        } catch {
          /* already gone */
        }
      }
    }
    this.rooms.clear();
  }
}

export const hub = new Hub();
export type { PlayerRef };
