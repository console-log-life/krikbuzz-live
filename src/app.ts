import express, { type Express } from 'express';
import cors from 'cors';
import compression from 'compression';
import helmet from 'helmet';
import { env } from './config/env.js';
import { logger } from './util/logger.js';
import { forbidden } from './util/errors.js';
import { healthRouter } from './routes/health.js';
import { authRouter } from './routes/auth.js';
import { matchesRouter } from './routes/matches.js';
import { leaguesRouter } from './routes/leagues.js';
import { pushRouter } from './routes/push.js';
import { metricsRouter } from './routes/metrics.js';
import { errorHandler, notFoundHandler } from './middleware/error.js';

/**
 * CORS from `CORS_ORIGIN`: an exact list of origins, or `*` for local work.
 *
 * An origin that is not on the list is refused with the API's own error shape
 * rather than a silent failure, so a misconfigured deployment says what is
 * wrong. Production refuses to start on `*` at all (see `assertProductionConfig`).
 */
export function corsOptions(): Parameters<typeof cors>[0] {
  if (env.corsOrigin === '*') {
    if (env.nodeEnv === 'production') {
      logger.warn('CORS_ORIGIN is "*" in production; set it to the web client origin');
    }
    return { origin: true, maxAge: 600 };
  }

  const allowed = env.corsOrigin
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);

  return {
    origin: (origin, callback) => {
      // A request with no Origin header is not a browser cross-origin call:
      // curl, a health check or the load test. Those are allowed through.
      if (!origin || allowed.includes(origin)) {
        callback(null, true);
        return;
      }
      callback(forbidden(`Origin ${origin} is not allowed by CORS_ORIGIN.`));
    },
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['content-type', 'authorization'],
    maxAge: 600,
  };
}

export function createApp(): Express {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Standard hardening headers. No HTML is served from this origin, so the
  // content policy is left to the web client; resources must stay readable
  // cross-origin because the client is deployed separately.
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );

  app.use(cors(corsOptions()));

  // The scoreboard, the worm and a match of commentary are all JSON, and they
  // compress about five to one. The WebSocket is deliberately left alone:
  // per-message deflate costs CPU on every ball for every socket.
  app.use(compression());
  // Bearer tokens only, no cookies, and nothing this API accepts is large.
  app.use(express.json({ limit: '64kb' }));

  app.use('/api', healthRouter);
  app.use('/api', authRouter);
  app.use('/api', matchesRouter);
  app.use('/api', leaguesRouter);
  app.use('/api', pushRouter);
  app.use('/api', metricsRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
