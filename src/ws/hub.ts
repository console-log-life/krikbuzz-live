import type { WebSocket } from 'ws';
import { logger } from '../util/logger.js';
import type { BallMessage, ServerMessage } from './messages.js';

export type ClientState = 'catching_up' | 'live';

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
}

let clientCounter = 0;

/**
 * One in-process registry of sockets per match.
 *
 * The reconnect contract: a socket is registered before its replay starts, so
 * balls produced during the replay are buffered rather than lost. Once the
 * replay has been written, the buffer is flushed (skipping anything already
 * sent) and the socket goes live. `lastSentSeq` makes every send idempotent, so
 * a ball is never delivered twice or out of order.
 */
export class Hub {
  private readonly rooms = new Map<string, Set<HubClient>>();

  register(socket: WebSocket, matchId: string, since: number): HubClient {
    const client: HubClient = {
      id: `c${++clientCounter}`,
      socket,
      matchId,
      state: 'catching_up',
      lastSentSeq: Number.isFinite(since) && since > 0 ? Math.floor(since) : 0,
      buffer: [],
      isAlive: true,
      connectedAt: Date.now(),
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

  /**
   * Sends one ball to every socket watching the match. Sockets still catching up
   * buffer it; live sockets receive it immediately, at most once.
   */
  broadcastBall(message: BallMessage): number {
    const room = this.rooms.get(message.matchId);
    if (!room) return 0;
    let delivered = 0;
    for (const client of room) {
      if (client.state === 'catching_up') {
        client.buffer.push(message);
        continue;
      }
      if (message.seq <= client.lastSentSeq) continue;
      if (this.send(client, message)) {
        client.lastSentSeq = message.seq;
        delivered += 1;
      }
    }
    return delivered;
  }

  /** Fan-out for everything that is not a ball; these carry no feed position. */
  broadcastEvent(matchId: string, message: ServerMessage): number {
    const room = this.rooms.get(matchId);
    if (!room) return 0;
    let delivered = 0;
    for (const client of room) {
      if (this.send(client, message)) delivered += 1;
    }
    return delivered;
  }

  /**
   * Writes the replayed balls, flushes anything buffered meanwhile, and marks the
   * socket live. The flush and the state change happen in one synchronous step,
   * so no ball can slip through the gap between them.
   */
  goLive(client: HubClient, replayed: readonly BallMessage[]): { sent: number } {
    let sent = 0;
    for (const message of replayed) {
      if (message.seq <= client.lastSentSeq) continue;
      if (this.send(client, { ...message, replay: true })) {
        client.lastSentSeq = message.seq;
        sent += 1;
      }
    }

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

  send(client: HubClient, message: ServerMessage): boolean {
    // 1 === WebSocket.OPEN. Compared numerically so the hub stays testable
    // against a plain fake socket.
    if (client.socket.readyState !== 1) return false;
    try {
      client.socket.send(JSON.stringify(message));
      return true;
    } catch (err) {
      logger.warn('socket send failed', { clientId: client.id, error: (err as Error).message });
      return false;
    }
  }

  closeAll(): void {
    for (const room of this.rooms.values()) {
      for (const client of room) {
        try {
          client.socket.close(1001, 'server shutting down');
        } catch {
          /* already gone */
        }
      }
    }
    this.rooms.clear();
  }
}

export const hub = new Hub();
