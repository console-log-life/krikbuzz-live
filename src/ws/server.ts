import type { Server as HttpServer } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { env } from '../config/env.js';
import { logger } from '../util/logger.js';
import { REPLAY_BATCH, ballsSince } from '../services/ballService.js';
import { hub, type HubClient } from './hub.js';
import type { BallMessage } from './messages.js';

const HEARTBEAT_MS = 15_000;
/** Safety valve: a client asking for everything from scratch is still bounded. */
const MAX_REPLAY_BALLS = 5_000;

function parseQuery(url: string | undefined): { matchId: string; since: number } {
  const parsed = new URL(url ?? '/ws', 'http://localhost');
  const matchId = parsed.searchParams.get('matchId') ?? env.demoMatchId;
  const sinceRaw = Number(parsed.searchParams.get('since') ?? '0');
  const since = Number.isFinite(sinceRaw) && sinceRaw > 0 ? Math.floor(sinceRaw) : 0;
  return { matchId, since };
}

function ballMessage(matchId: string, ball: BallMessage['ball']): BallMessage {
  return { type: 'ball', seq: ball.seq, matchId, ball };
}

/**
 * Catches a freshly connected socket up with everything it missed.
 *
 * The socket is already registered in the hub, so any ball produced while these
 * database reads are in flight lands in the client's buffer. When the reads are
 * done the buffer is flushed and the socket goes live, both in one synchronous
 * step.
 */
async function catchUp(client: HubClient): Promise<number> {
  let replayed = 0;
  let cursor = client.lastSentSeq;

  while (replayed < MAX_REPLAY_BALLS) {
    const batch = await ballsSince(client.matchId, cursor, REPLAY_BATCH);
    if (batch.length === 0) break;
    const last = batch[batch.length - 1];
    if (!last) break;
    cursor = last.seq;

    if (batch.length === REPLAY_BATCH) {
      // More to come: write this chunk and keep buffering live balls.
      replayed += hub.sendReplayChunk(
        client,
        batch.map((ball) => ballMessage(client.matchId, ball)),
      );
      continue;
    }

    // Final chunk: write it, flush the buffer and go live without yielding.
    const { sent } = hub.goLive(
      client,
      batch.map((ball) => ballMessage(client.matchId, ball)),
    );
    return replayed + sent;
  }

  const { sent } = hub.goLive(client, []);
  return replayed + sent;
}

export function attachWebSocketServer(server: HttpServer): WebSocketServer {
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (socket: WebSocket, request) => {
    const { matchId, since } = parseQuery(request.url);
    const client = hub.register(socket, matchId, since);

    hub.send(client, { type: 'hello', matchId, since, instanceId: env.instanceId });

    socket.on('pong', () => {
      client.isAlive = true;
    });

    socket.on('message', (raw) => {
      try {
        const data = JSON.parse(String(raw)) as { type?: string };
        if (data.type === 'ping') hub.send(client, { type: 'pong' });
      } catch {
        /* clients are not required to send anything */
      }
    });

    socket.on('close', () => hub.unregister(client));
    socket.on('error', (err) => {
      logger.warn('socket error', { clientId: client.id, error: err.message });
      hub.unregister(client);
    });

    void catchUp(client)
      .then((replayed) => {
        hub.send(client, {
          type: 'synced',
          matchId,
          lastSeq: client.lastSentSeq,
          replayed,
        });
        logger.debug('client synced', { clientId: client.id, matchId, since, replayed });
      })
      .catch((err: Error) => {
        logger.error('catch-up failed', { clientId: client.id, error: err.message });
        hub.send(client, {
          type: 'error',
          error: { code: 'replay_failed', message: 'Could not replay missed balls.' },
        });
        // Still let the socket receive live balls rather than stranding it.
        hub.goLive(client, []);
      });
  });

  // Heartbeat: anything that misses a ping/pong round trip is dropped.
  const heartbeat = setInterval(() => {
    for (const matchId of hub.matches()) {
      for (const client of hub.clients(matchId)) {
        if (!client.isAlive) {
          hub.unregister(client);
          client.socket.terminate();
          continue;
        }
        client.isAlive = false;
        try {
          client.socket.ping();
        } catch {
          hub.unregister(client);
        }
      }
    }
  }, HEARTBEAT_MS);
  heartbeat.unref?.();

  wss.on('close', () => clearInterval(heartbeat));

  return wss;
}
