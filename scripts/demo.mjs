#!/usr/bin/env node
/**
 * One command to see the whole thing running:
 *
 *   npm run demo
 *
 * It brings up Mongo and Redis with Docker, starts the API, waits until the
 * match simulator is actually producing balls, fills the match with a few fans
 * (predictions, chat, reactions and a private league), starts the web client,
 * and then prints what to open and who to log in as.
 *
 * Ctrl-C stops the API and the web client. The containers are left running on
 * purpose; `docker compose down` puts them away.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createConnection } from 'node:net';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const API_PORT = Number(process.env['PORT'] ?? 4000);
const WEB_PORT = Number(process.env['WEB_PORT'] ?? 3000);
const API = `http://127.0.0.1:${API_PORT}`;
const WEB = `http://127.0.0.1:${WEB_PORT}`;
const MATCH = process.env['DEMO_MATCH_ID'] ?? 'demo';

const children = [];
let stopping = false;
/** Set only when this run brought containers up, so shutdown can say so. */
let startedContainers = false;

const step = (text) => console.log(`\n\u2022 ${text}`);
const note = (text) => console.log(`  ${text}`);

/* ------------------------------------------------------------------ helpers */

function portOpen(port, host = '127.0.0.1') {
  return new Promise((done) => {
    const socket = createConnection({ port, host });
    const finish = (value) => {
      socket.destroy();
      done(value);
    };
    socket.setTimeout(1_000);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

async function waitFor(label, check, { tries = 60, waitMs = 1_000 } = {}) {
  for (let i = 0; i < tries; i += 1) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, waitMs));
  }
  throw new Error(`${label} did not come up in ${Math.round((tries * waitMs) / 1000)}s.`);
}

/**
 * The whole command goes in one string and the argument array stays empty.
 * Node warns (DEP0190) when arguments are passed alongside `shell: true`
 * because the shell, not Node, splits them, and the shell is not optional
 * here: npm is a `.cmd` on Windows, which Node refuses to spawn without one.
 * Nothing interpolated into these commands comes from outside this file.
 */
async function run(commandLine, options = {}) {
  const child = spawn(commandLine, [], { cwd: root, shell: true, stdio: 'inherit', ...options });
  const [code] = await once(child, 'exit');
  return code === 0;
}

function start(name, commandLine, options = {}) {
  const child = spawn(commandLine, [], {
    cwd: root,
    shell: true,
    stdio: ['ignore', 'inherit', 'inherit'],
    ...options,
  });
  child.on('exit', (code) => {
    if (!stopping) {
      console.error(`\n${name} exited with code ${code}. Stopping the rest.`);
      shutdown(1);
    }
  });
  children.push({ name, child });
  return child;
}

function shutdown(code) {
  if (stopping) return;
  stopping = true;
  const stopped = children.map(({ name }) => name.replace(/^The /, 'the '));
  for (const { child } of children) {
    try {
      if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/t', '/f']);
      else child.kill('SIGINT');
    } catch {
      /* already gone */
    }
  }
  // Only what this run actually did: a failure in the first step has nothing
  // to stop, and may not have started a container either.
  if (stopped.length > 0) console.log(`\nStopped ${stopped.join(' and ')}.`);
  if (startedContainers) {
    console.log('The containers are still up; `docker compose down` puts them away.');
  }
  setTimeout(() => process.exit(code), 500);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

/* ------------------------------------------------------------------- the env */

function ensureEnv() {
  const envPath = resolve(root, '.env');
  if (!existsSync(envPath)) {
    copyFileSync(resolve(root, '.env.example'), envPath);
    const secret = randomBytes(32).toString('hex');
    const filled = readFileSync(envPath, 'utf8')
      .replace('JWT_SECRET=replace-with-a-long-random-string', `JWT_SECRET=${secret}`)
      .replace('ADMIN_PASSWORD=change-this-admin-password', 'ADMIN_PASSWORD=demo-admin-9000')
      .replace('REDIS_URL=', 'REDIS_URL=redis://127.0.0.1:6379');
    writeFileSync(envPath, filled);
    note('Wrote .env from .env.example with a fresh JWT secret.');
  }
  const env = Object.fromEntries(
    readFileSync(envPath, 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#') && line.includes('='))
      .map((line) => {
        const at = line.indexOf('=');
        return [line.slice(0, at), line.slice(at + 1)];
      }),
  );
  return {
    adminEmail: env['ADMIN_EMAIL'] ?? 'admin@krikbuzz.local',
    adminPassword: env['ADMIN_PASSWORD'] ?? '',
  };
}

/* ---------------------------------------------------------------- the pieces */

async function bringUpDatabases() {
  const [mongo, redis] = await Promise.all([portOpen(27017), portOpen(6379)]);
  if (mongo && redis) {
    note('Mongo and Redis are already listening; leaving them alone.');
    return;
  }
  // Only the ones that are missing: on a machine that already runs Redis as a
  // service, starting the container would just fight it for the port.
  const wanted = [!mongo ? 'mongo' : null, !redis ? 'redis' : null].filter(Boolean);
  note(`Starting ${wanted.join(' and ')} with Docker.`);
  const ok = await run(['docker', 'compose', 'up', '-d', ...wanted].join(' '));
  if (!ok && !(await portOpen(27017))) {
    throw new Error(
      'Could not start the databases. Start Docker Desktop, or run a local mongod on 27017 and try again.',
    );
  }
  startedContainers = true;
  await waitFor('Mongo', () => portOpen(27017));
  if (!(await portOpen(6379))) {
    note('Redis is not up. That is fine - a single instance works without it.');
  }
}

async function apiReady() {
  try {
    const res = await fetch(`${API}/api/ready`);
    return res.ok;
  } catch {
    return false;
  }
}

async function ballsFlowing() {
  try {
    const res = await fetch(`${API}/api/matches/${MATCH}/state`);
    if (!res.ok) return false;
    const body = await res.json();
    return (body.lastSeq ?? 0) > 0;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------- the seed data */

const FANS = [
  { name: 'Priya Nair', email: 'priya@krikbuzz.local', bucket: '6-10', says: 'Spin from both ends now, surely.' },
  { name: 'Arjun Mehta', email: 'arjun@krikbuzz.local', bucket: '11+', says: 'Six more and this chase is on.' },
  { name: 'Fatima Sheikh', email: 'fatima@krikbuzz.local', bucket: '0-5', says: 'Field is up, one mistake and it is over.' },
  { name: 'Dev Patel', email: 'dev@krikbuzz.local', bucket: '6-10', says: 'Best over of the innings, that.' },
];
const FAN_PASSWORD = 'krikbuzz-demo-7';

async function get(path, token) {
  const res = await fetch(`${API}/api${path}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  return res.ok ? res.json() : null;
}

async function post(path, body, token) {
  const res = await fetch(`${API}/api${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let parsed;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { raw: text };
  }
  return { ok: res.ok, status: res.status, body: parsed };
}

async function tokenFor(fan) {
  const signedUp = await post('/auth/signup', {
    email: fan.email,
    password: FAN_PASSWORD,
    name: fan.name,
  });
  if (signedUp.ok) return signedUp.body.token;
  const loggedIn = await post('/auth/login', { email: fan.email, password: FAN_PASSWORD });
  if (loggedIn.ok) return loggedIn.body.token;
  throw new Error(`Could not sign ${fan.name} in: ${loggedIn.status} ${JSON.stringify(loggedIn.body)}`);
}

/** Two overs ahead of the one in progress, so it cannot lock mid-seed. */
async function openOver() {
  const body = await get(`/matches/${MATCH}/state`);
  const completed = Number(String(body?.score?.overs ?? '0.0').split('.')[0] ?? 0);
  return {
    innings: body?.match?.currentInnings ?? 1,
    over: completed + 2,
    seq: Math.max(1, Number(body?.lastSeq ?? 1)),
  };
}

async function seed() {
  const { innings, over, seq } = await openOver();
  const counts = { predictions: 0, messages: 0, reactions: 0 };
  const tokens = [];

  for (const fan of FANS) {
    const token = await tokenFor(fan);
    tokens.push(token);

    const prediction = await post(`/matches/${MATCH}/predictions`, { innings, over, bucket: fan.bucket }, token);
    if (prediction.ok) counts.predictions += 1;

    const message = await post(`/matches/${MATCH}/chat`, { text: fan.says }, token);
    if (message.ok) counts.messages += 1;

    const reaction = await post(`/matches/${MATCH}/react`, { seq, emoji: '\u{1F525}' }, token);
    if (reaction.ok) counts.reactions += 1;
  }

  note(
    `${counts.predictions} predictions on over ${over} of innings ${innings}, ` +
      `${counts.messages} chat messages, ${counts.reactions} reactions.`,
  );

  // A private league with the first fan as owner and the rest joined by code.
  // A second run reuses the one already there rather than making another.
  const LEAGUE = 'Hostel Block C';
  const mine = await get('/leagues', tokens[0]);
  const existing = mine?.leagues?.find((entry) => entry.name === LEAGUE);
  const league = existing ? { ok: true, body: { league: existing } } : await post('/leagues', { name: LEAGUE }, tokens[0]);
  if (league.ok) {
    const code = league.body.league?.code;
    for (const token of tokens.slice(1)) {
      // A 409 here only means this fan joined on an earlier run.
      await post('/leagues/join', { code }, token);
    }
    const after = await get('/leagues', tokens[0]);
    const members = after?.leagues?.find((entry) => entry.code === code)?.memberCount ?? 1;
    note(`League "${LEAGUE}" (code ${code}) with ${members} members.`);
  } else {
    note(`Could not set the league up: ${league.body.error?.message ?? league.status}`);
  }
}

/* --------------------------------------------------------------------- main */

async function main() {
  console.log('Krikbuzz Live - local demo');

  step('Checking the databases');
  await bringUpDatabases();

  const { adminEmail, adminPassword } = ensureEnv();

  step('Starting the API');
  start('The API', 'npm run dev');
  await waitFor('The API', apiReady, { tries: 90 });
  note(`${API}/api/health is answering.`);
  await waitFor('The simulator', ballsFlowing, { tries: 60 });
  note('Balls are being bowled.');

  step('Filling the match with fans');
  await seed();

  step('Starting the web client');
  start('The web client', 'npm run dev', { cwd: resolve(root, 'web') });
  await waitFor('The web client', async () => {
    try {
      return (await fetch(WEB)).ok;
    } catch {
      return false;
    }
  }, { tries: 90 });

  console.log(`
  Open            ${WEB}/match/${MATCH}
  Operations      ${WEB}/admin        (admin only, refreshes every 5s)
  API             ${API}/api/matches/${MATCH}/state

  Admin           ${adminEmail} / ${adminPassword}
  Any fan         ${FANS[0].email} / ${FAN_PASSWORD}

  Worth a try
    - watch the ball feed and the worm move on their own
    - predict the next over, then watch it lock when the over starts
    - switch the commentary language, turn on Data Saver
    - pull the network down for ten seconds and come back: nothing is missed
    - ask the match a question, try an abusive chat message

  Ctrl-C stops the API and the web client.
`);
}

main().catch((error) => {
  console.error(`\nDemo failed: ${error instanceof Error ? error.message : String(error)}`);
  shutdown(1);
});
