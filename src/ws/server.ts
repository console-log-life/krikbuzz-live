import type { Server as HttpServer } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { env } from '../config/env.js';
import { metrics } from '../services/metrics.js';
import { logger } from '../util/logger.js';
import { REPLAY_BATCH, ballsSince } from '../services/ballService.js';
import { RECAP_BALL_LIMIT, recapForBalls } from '../services/catchupService.js';
import { MIN_RECAP_BALLS } from '../features/catchup.js';
import { hub, type ClientMode, type HubClient } from './hub.js';
import { getRoster, getTeams, loadRoster } from './roster.js';
import { isLang, type Lang } from '../features/commentaryTemplates.js';
import { verifyToken } from '../middleware/auth.js';
import type { BallMessage } from './messages.js';
import type { BallPayload } from '../models/ball.js';

const HEARTBEAT_MS = 15_000;
/** Safety valve: a client asking for everything from scratch is still bounded. */
const MAX_REPLAY_BALLS = 5_000;

interface SocketQuery {
  matchId: string;
  since: number;
  lang: Lang;
  mode: ClientMode;
  userId: string | null;
}

/**
 * The fan on this socket, if it presented a token.
 *
 * Only used to address messages meant for particular fans, such as a private
 * league's standings; the feed itself is public and a socket without a token is
 * never refused. The signature is checked here without a database read, so a
 * connection stays cheap; endpoints that act on a fan's behalf still go through
 * `requireAuth`, which re-reads the account.
 */
function identify(token: string | null): string | null {
  if (!token) return null;
  try {
    return verifyToken(token).sub;
  } catch {
    return null;
  }
}

/**
 * `lang` and `mode` are optional and default to the behaviour the feed has always
 * had, so a client that knows nothing about them is unaffected.
 */
function parseQuery(url: string | undefined): SocketQuery {
  const parsed = new URL(url ?? '/ws', 'http://localhost');
  const matchId = parsed.searchParams.get('matchId') ?? env.demoMatchId;
  const sinceRaw = Number(parsed.searchParams.get('since') ?? '0');
  const since = Number.isFinite(sinceRaw) && sinceRaw > 0 ? Math.floor(sinceRaw) : 0;
  const langRaw = parsed.searchParams.get('lang');
  const lang: Lang = isLang(langRaw) ? langRaw : 'en';
  const mode: ClientMode = parsed.searchParams.get('mode') === 'lite' ? 'lite' : 'full';
  const userId = identify(parsed.searchParams.get('token'));
  return { matchId, since, lang, mode, userId };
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
async function catchUp(client: HubClient): Promise<{ replayed: number; missed: BallPayload[] }> {
  let replayed = 0;
  let cursor = client.lastSentSeq;
  // Kept so the catch-up recap can be built from the same balls, without a
  // second read. Bounded, so a client asking from zero cannot blow up memory.
  const missed: BallPayload[] = [];

  const remember = (batch: readonly BallPayload[]): void => {
    for (const ball of batch) {
      if (missed.length >= RECAP_BALL_LIMIT) break;
      missed.push(ball);
    }
  };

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
      remember(batch);
      continue;
    }

    // Final chunk: write it, flush the buffer and go live without yielding.
    const { sent } = hub.goLive(
      client,
      batch.map((ball) => ballMessage(client.matchId, ball)),
    );
    remember(batch);
    return { replayed: replayed + sent, missed };
  }

  const { sent } = hub.goLive(client, []);
  return { replayed: replayed + sent, missed };
}

/**
 * "Kya chhoota?" — a short recap for a fan who missed a stretch of the match.
 *
 * Built only after the replay and the buffered live balls have been written and
 * the socket is live, so it can never sit between a ball and the fan. It goes to
 * that one socket.
 */
function sendCatchupRecap(client: HubClient, missed: readonly BallPayload[]): void {
  if (missed.length < MIN_RECAP_BALLS) return;

  void recapForBalls(client.matchId, missed)
    .then((recap) => {
      if (!recap) return;
      hub.send(client, {
        type: 'catchup',
        matchId: client.matchId,
        fromSeq: recap.facts.fromSeq,
        toSeq: recap.facts.toSeq,
        text: recap.text,
        source: recap.source,
        facts: recap.facts as unknown as Record<string, unknown>,
      });
    })
    .catch((err: Error) => logger.warn('catch-up recap failed', { error: err.message }));
}

export function attachWebSocketServer(server: HttpServer): WebSocketServer {
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (socket: WebSocket, request) => {
    const { matchId, since, lang, mode, userId } = parseQuery(request.url);
    const client = hub.register(socket, matchId, since, { lang, mode, userId });

    // A Data Saver client is sent the squad list once, so later messages can
    // refer to a player by position instead of by name.
    const greet = (): void => {
      hub.send(client, {
        type: 'hello',
        matchId,
        since,
        instanceId: env.instanceId,
        lang,
        mode,
        ...(mode === 'lite' ? { roster: getRoster(matchId), teams: getTeams(matchId) } : {}),
      });
    };
    if (mode === 'lite' && getRoster(matchId).length === 0) {
      void loadRoster(matchId).then(greet).catch(greet);
    } else {
      greet();
    }

    socket.on('pong', () => {
      client.isAlive = true;
    });

    socket.on('message', (raw) => {
      try {
        const data = JSON.parse(String(raw)) as { type?: string; token?: string };
        if (data.type === 'ping') hub.send(client, { type: 'pong' });
        // A client that would rather not put its token in the URL can send it
        // here instead; the effect is the same.
        if (data.type === 'auth') client.userId = identify(data.token ?? null);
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
      .then(({ replayed, missed }) => {
        metrics.recordReplay(replayed);
        hub.send(client, {
          type: 'synced',
          matchId,
          lastSeq: client.lastSentSeq,
          replayed,
        });
        logger.debug('client synced', { clientId: client.id, matchId, since, replayed });
        sendCatchupRecap(client, missed);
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
        // Data Saver clients also get their running total here, about 60 bytes.
        if (client.mode === 'lite' && client.isAlive && client.state === 'live') {
          const usage = hub.usage(client);
          hub.send(client, { type: 'data_usage', matchId, ...usage });
        }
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
