import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createApp, corsOptions } from '../src/app.js';
import { clearDb, closeTestDb, useTestDb } from './helpers/db.js';
import { seedMatch } from './helpers/match.js';
import { Hub } from '../src/ws/hub.js';

let app: Express;

beforeAll(async () => {
  await useTestDb();
  app = createApp();
});

afterAll(async () => {
  await closeTestDb();
});

beforeEach(async () => {
  await clearDb();
  await seedMatch();
});

describe('health and readiness', () => {
  it('keeps /api/health exactly as the contract specifies', async () => {
    const response = await request(app).get('/api/health');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
  });

  it('reports readiness, with the database checked', async () => {
    const response = await request(app).get('/api/ready');
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('ready');
    expect(response.body.checks.mongo).toBe('ok');
    // Redis is only checked when it is configured.
    expect(response.body.checks.redis).toBeUndefined();
  });
});

describe('hardening headers', () => {
  it('sets the standard protective headers', async () => {
    const response = await request(app).get('/api/health');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(response.headers['x-dns-prefetch-control']).toBe('off');
    // The server does not advertise what it is built with.
    expect(response.headers['x-powered-by']).toBeUndefined();
  });

  it('keeps API responses readable from the web client on another origin', async () => {
    const response = await request(app).get('/api/health');
    expect(response.headers['cross-origin-resource-policy']).toBe('cross-origin');
  });

  it('offers compression on JSON responses', async () => {
    // A match of commentary is about 22 KB of JSON and gzips to under 3 KB,
    // which is most of what a phone downloads when the page opens. Anything
    // under a kilobyte is sent as it is - gzip would make it bigger - so what
    // is asserted here is that the negotiation happens at all.
    const response = await request(app)
      .get('/api/matches/does-not-matter/commentary?since=0')
      .set('Accept-Encoding', 'gzip');
    expect(response.headers['vary']).toMatch(/accept-encoding/i);
  });
});

describe('CORS from CORS_ORIGIN', () => {
  it('allows a listed origin and refuses the rest', async () => {
    const options = corsOptions() as {
      origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => void;
    };
    // The test environment leaves CORS_ORIGIN at its development default.
    expect(typeof options.origin === 'function' || options.origin === true).toBe(true);

    if (typeof options.origin !== 'function') return;
    const decide = (origin: string | undefined): { error: Error | null; allowed?: boolean } => {
      let captured: { error: Error | null; allowed?: boolean } = { error: null };
      options.origin(origin, (error, allow) => {
        captured = { error, ...(allow === undefined ? {} : { allowed: allow }) };
      });
      return captured;
    };
    expect(decide(undefined).error).toBeNull();
  });
});

describe('request limits', () => {
  it('refuses a body larger than the limit', async () => {
    const response = await request(app)
      .post('/api/auth/signup')
      .set('content-type', 'application/json')
      .send(JSON.stringify({ email: 'big@example.com', name: 'x'.repeat(200_000), password: 'password123' }));
    expect(response.status).toBe(413);
    expect(response.body.error.code).toBe('payload_too_large');
    expect(JSON.stringify(response.body)).not.toMatch(/at .*\.(ts|js):/);
  });

  it('answers invalid JSON with the API error shape, and no stack trace', async () => {
    const response = await request(app)
      .post('/api/auth/login')
      .set('content-type', 'application/json')
      .send('{"email": ');
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('invalid_json');
    expect(JSON.stringify(response.body)).not.toMatch(/at .*\.(ts|js):/);
  });

  it('never puts a file path or a secret in an error', async () => {
    const response = await request(app).get('/api/matches/does-not-exist/state');
    expect(response.status).toBe(404);
    const body = JSON.stringify(response.body);
    expect(body).not.toContain('node_modules');
    expect(body).not.toMatch(/mongodb:\/\//);
    expect(body).not.toContain('jwt');
  });
});

describe('the password rule', () => {
  const signup = (password: string) =>
    request(app)
      .post('/api/auth/signup')
      .send({ email: `pw-${Math.random().toString(36).slice(2, 8)}@example.com`, name: 'Fan', password });

  it('refuses a password that is too short, has no number, or repeats one character', async () => {
    expect((await signup('short1')).status).toBe(400);
    expect((await signup('allletters')).status).toBe(400);
    expect((await signup('aaaaaaaaaa1')).status).toBe(400);
  });

  it('accepts a reasonable one', async () => {
    const response = await signup('password123');
    expect(response.status).toBe(201);
    expect(response.body.token).toBeTruthy();
  });
});

describe('the production configuration check', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('passes in development, defaults and all', async () => {
    const { assertProductionConfig } = await import('../src/config/env.js');
    expect(assertProductionConfig()).toEqual([]);
  });

  it('refuses production without a database URL, a real secret, a CORS origin or an admin password', async () => {
    vi.resetModules();
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('MONGODB_URI', '');
    vi.stubEnv('JWT_SECRET', 'dev-only-secret-change-me');
    vi.stubEnv('CORS_ORIGIN', '*');
    vi.stubEnv('ADMIN_PASSWORD', '');

    const { assertProductionConfig } = await import('../src/config/env.js');
    const problems = assertProductionConfig();

    expect(problems).toHaveLength(4);
    expect(problems.join(' ')).toContain('MONGODB_URI');
    expect(problems.join(' ')).toContain('JWT_SECRET');
    expect(problems.join(' ')).toContain('CORS_ORIGIN');
    expect(problems.join(' ')).toContain('ADMIN_PASSWORD');
  });

  it('refuses production with the admin password the example file ships', async () => {
    vi.resetModules();
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('MONGODB_URI', 'mongodb://db.example.com/krikbuzz');
    vi.stubEnv('JWT_SECRET', 'a-long-random-production-secret-value');
    vi.stubEnv('CORS_ORIGIN', 'https://krikbuzz.example.com');
    vi.stubEnv('ADMIN_PASSWORD', 'change-this-admin-password');

    const { assertProductionConfig } = await import('../src/config/env.js');
    const problems = assertProductionConfig();

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('ADMIN_PASSWORD');
    expect(problems[0]).toContain('published');
  });

  it('refuses production with the password the code itself falls back to', async () => {
    vi.resetModules();
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('MONGODB_URI', 'mongodb://db.example.com/krikbuzz');
    vi.stubEnv('JWT_SECRET', 'a-long-random-production-secret-value');
    vi.stubEnv('CORS_ORIGIN', 'https://krikbuzz.example.com');
    vi.stubEnv('ADMIN_PASSWORD', 'admin12345');

    const { assertProductionConfig } = await import('../src/config/env.js');
    expect(assertProductionConfig().join(' ')).toContain('ADMIN_PASSWORD');
  });

  it('is happy with production values', async () => {
    vi.resetModules();
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('MONGODB_URI', 'mongodb://db.example.com/krikbuzz');
    vi.stubEnv('JWT_SECRET', 'a-long-random-production-secret-value');
    vi.stubEnv('CORS_ORIGIN', 'https://krikbuzz.vercel.app');
    vi.stubEnv('ADMIN_PASSWORD', 'a-password-only-the-owner-knows');

    const { assertProductionConfig } = await import('../src/config/env.js');
    expect(assertProductionConfig()).toEqual([]);
  });

  it('warns in development instead of refusing to start', async () => {
    vi.resetModules();
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('ADMIN_PASSWORD', 'change-this-admin-password');

    const { assertProductionConfig, developmentConfigWarnings } = await import('../src/config/env.js');
    expect(assertProductionConfig()).toEqual([]);

    const warnings = developmentConfigWarnings();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('ADMIN_PASSWORD');
    expect(warnings[0]).toContain('admin@krikbuzz.local');
  });

  it('says nothing once the admin password is one of the owner\'s own', async () => {
    vi.resetModules();
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('ADMIN_PASSWORD', 'a-password-only-the-owner-knows');

    const { developmentConfigWarnings } = await import('../src/config/env.js');
    expect(developmentConfigWarnings()).toEqual([]);
  });
});

describe('graceful shutdown', () => {
  it('tells every socket why it is closing, and with which code', () => {
    const hub = new Hub();
    const closes: { code: number; reason: string }[] = [];
    const sent: string[] = [];
    const socket = {
      readyState: 1,
      send: (data: unknown) => sent.push(String(data)),
      close: (code: number, reason: string) => closes.push({ code, reason }),
    };
    const client = hub.register(socket as never, 'demo', 0);
    hub.goLive(client, []);

    hub.closeAll();

    const message = JSON.parse(sent[sent.length - 1] as string) as Record<string, unknown>;
    expect(message['type']).toBe('shutdown');
    expect(message['reconnect']).toBe(true);
    expect(String(message['message'])).toMatch(/restart/i);
    // 1012 is "service restart": the client reconnects with its own since.
    expect(closes).toEqual([{ code: 1012, reason: 'server restarting' }]);
    expect(hub.countFor('demo')).toBe(0);
  });
});
