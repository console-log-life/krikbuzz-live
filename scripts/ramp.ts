/**
 * Ramping WebSocket load test: where does this actually break?
 *
 * Holds a growing population of clients against one live match and records, at
 * each step, what the fans saw (latency percentiles, missed and out-of-order
 * balls) and what the server was doing at the same moment (CPU, memory,
 * event-loop lag, fan-out time, socket backpressure) from `GET /api/metrics`.
 *
 *   npx tsx scripts/ramp.ts --url ws://localhost:4000/ws \
 *     --steps 50,250,500,1000,2000 --hold 30 \
 *     --admin admin@krikbuzz.local --password <ADMIN_PASSWORD> \
 *     --json docs/ramp.json
 *
 * The counters are reset at the start of every step, so a step's server-side
 * numbers describe that step and not the whole run.
 */
import WebSocket from 'ws';

interface Options {
  url: string;
  steps: number[];
  holdMs: number;
  matchId: string;
  mode: 'full' | 'lite';
  adminEmail: string;
  adminPassword: string;
  jsonPath: string | null;
  label: string;
  /** Ball intervals to step through once the client ladder is at its top. */
  speeds: number[];
  /**
   * How long to wait after opening sockets before measuring.
   *
   * A step that measures the first ball after hundreds of new connections is
   * measuring the connection burst and a cold fan-out loop, not the steady
   * cost: V8 has not optimised a loop it has only run fifty times. Waiting a
   * few balls settles both.
   */
  settleMs: number;
}

function parseArgs(argv: string[]): Options {
  const options: Options = {
    url: 'ws://localhost:4000/ws',
    steps: [50, 250, 500, 1000, 2000],
    holdMs: 30_000,
    matchId: 'demo',
    mode: 'full',
    adminEmail: 'admin@krikbuzz.local',
    adminPassword: '',
    jsonPath: null,
    label: 'before',
    speeds: [],
    settleMs: 8_000,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = argv[i + 1];
    switch (arg) {
      case '--url':
        if (value) options.url = value;
        i += 1;
        break;
      case '--steps':
        if (value) {
          options.steps = value
            .split(',')
            .map((part) => Math.max(1, Number(part.trim())))
            .filter((count) => Number.isFinite(count));
        }
        i += 1;
        break;
      case '--hold':
        if (value) options.holdMs = Math.max(5, Number(value)) * 1_000;
        i += 1;
        break;
      case '--match':
        if (value) options.matchId = value;
        i += 1;
        break;
      case '--mode':
        if (value === 'lite' || value === 'full') options.mode = value;
        i += 1;
        break;
      case '--admin':
        if (value) options.adminEmail = value;
        i += 1;
        break;
      case '--password':
        if (value) options.adminPassword = value;
        i += 1;
        break;
      case '--json':
        if (value) options.jsonPath = value;
        i += 1;
        break;
      case '--label':
        if (value) options.label = value;
        i += 1;
        break;
      case '--settle':
        if (value) options.settleMs = Math.max(0, Number(value)) * 1_000;
        i += 1;
        break;
      case '--speeds':
        if (value) {
          options.speeds = value
            .split(',')
            .map((part) => Math.max(250, Number(part.trim())))
            .filter((ms) => Number.isFinite(ms));
        }
        i += 1;
        break;
      default:
        break;
    }
  }
  return options;
}

interface Sample {
  at: number;
  seq: number;
  latency: number;
}

interface Client {
  id: number;
  socket: WebSocket;
  connectedAt: number;
  open: boolean;
  closedEarly: boolean;
  samples: Sample[];
  lastSeq: number;
  outOfOrder: number;
  duplicates: number;
  errors: number;
}

interface BallFrame {
  type: string;
  seq?: number;
  replay?: boolean;
  rp?: 1;
  t?: number;
  ball?: { timestamp?: string };
}

function sentAtOf(frame: BallFrame): number {
  if (typeof frame.t === 'number') return frame.t;
  return frame.ball?.timestamp ? Date.parse(frame.ball.timestamp) : NaN;
}

function percentile(sorted: number[], fraction: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index] as number;
}

/**
 * A fetch that tries again.
 *
 * With thousands of sockets open from this same process, an occasional HTTP
 * connection is refused before the server has drained its accept queue. That
 * is a property of running the clients and the server on one machine, not a
 * result, so it is retried rather than reported.
 */
async function tryFetch(url: string, init?: RequestInit, attempts = 5): Promise<Response | null> {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fetch(url, init);
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
    }
  }
  return null;
}

function httpBase(wsUrl: string): string {
  const url = new URL(wsUrl);
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
  url.pathname = '';
  url.search = '';
  return url.toString().replace(/\/$/, '');
}

/**
 * A socket URL that starts at the live edge.
 *
 * `since=0` would make every client replay the whole match from the database,
 * which is a different test (and swamps this one). Passing the current last
 * `seq` means a new client is owed nothing and goes straight to live balls, so
 * what is measured here is fan-out.
 */
function socketUrl(options: Options, since: number): string {
  const url = new URL(options.url);
  if (!url.searchParams.has('matchId')) url.searchParams.set('matchId', options.matchId);
  url.searchParams.set('since', String(since));
  if (options.mode === 'lite') url.searchParams.set('mode', 'lite');
  return url.toString();
}

async function latestSeq(base: string, matchId: string): Promise<number> {
  try {
    const response = await tryFetch(`${base}/api/matches/${matchId}/state`);
    if (!response) return 0;
    const data = (await response.json()) as { lastSeq?: number };
    return typeof data.lastSeq === 'number' ? data.lastSeq : 0;
  } catch {
    return 0;
  }
}

const clients: Client[] = [];

function addClients(target: string, count: number): void {
  for (let i = 0; i < count; i += 1) {
    const client: Client = {
      id: clients.length,
      socket: new WebSocket(target, { perMessageDeflate: false }),
      connectedAt: 0,
      open: false,
      closedEarly: false,
      samples: [],
      lastSeq: 0,
      outOfOrder: 0,
      duplicates: 0,
      errors: 0,
    };
    clients.push(client);

    client.socket.on('open', () => {
      client.open = true;
      client.connectedAt = Date.now();
    });
    client.socket.on('close', () => {
      if (client.open) client.closedEarly = true;
      client.open = false;
    });
    client.socket.on('error', () => {
      client.errors += 1;
    });
    client.socket.on('message', (raw) => {
      const receivedAt = Date.now();
      let frame: BallFrame;
      try {
        frame = JSON.parse(String(raw)) as BallFrame;
      } catch {
        client.errors += 1;
        return;
      }
      if (frame.type !== 'ball' || typeof frame.seq !== 'number') return;
      if (frame.replay || frame.rp) return;

      if (frame.seq < client.lastSeq) client.outOfOrder += 1;
      else if (frame.seq === client.lastSeq) client.duplicates += 1;
      else client.lastSeq = frame.seq;

      const sentAt = sentAtOf(frame);
      if (Number.isFinite(sentAt)) {
        client.samples.push({ at: receivedAt, seq: frame.seq, latency: receivedAt - sentAt });
      }
    });
  }
}

async function waitForConnections(expected: number, timeoutMs = 60_000): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const open = clients.filter((client) => client.open).length;
    if (open >= expected || Date.now() > deadline) return open;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

interface ServerMetrics {
  sockets?: { total: number };
  balls?: {
    broadcast: number;
    deliveries: number;
    fanoutMs?: { mean: number; p95: number; max: number };
    sendFailures: number;
    backpressureSkips: number;
    slowSocketsClosed: number;
  };
  process?: {
    rssMb: number;
    heapUsedMb: number;
    cpuPercent: number;
    eventLoopLagMs?: { mean: number; p95: number; max: number };
  };
}

/** Reading the snapshot defensively: an error body must not end the run. */
const fanoutP95 = (server: ServerMetrics | null): number => server?.balls?.fanoutMs?.p95 ?? 0;
const lagP95 = (server: ServerMetrics | null): number => server?.process?.eventLoopLagMs?.p95 ?? 0;
const lagMax = (server: ServerMetrics | null): number => server?.process?.eventLoopLagMs?.max ?? 0;
const rssMb = (server: ServerMetrics | null): number => server?.process?.rssMb ?? 0;
const cpuPercent = (server: ServerMetrics | null): number => server?.process?.cpuPercent ?? 0;

async function adminToken(base: string, options: Options): Promise<string> {
  const response = await tryFetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: options.adminEmail, password: options.adminPassword }),
  });
  if (!response) throw new Error(`cannot reach ${base}; is the server running?`);
  if (!response.ok) {
    throw new Error(
      `admin login failed (${response.status}). Pass --admin and --password for this server.`,
    );
  }
  const data = (await response.json()) as { token?: string };
  if (!data.token) throw new Error('admin login returned no token');
  return data.token;
}

interface StepResult {
  clients: number;
  /** The ball interval during this step, in milliseconds. */
  intervalMs: number;
  connected: number;
  deliveries: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  overOneSecond: number;
  missed: number;
  duplicates: number;
  outOfOrder: number;
  closedEarly: number;
  server: ServerMetrics | null;
}

function windowStats(
  from: number,
  to: number,
): Omit<StepResult, 'clients' | 'connected' | 'server' | 'intervalMs'> {
  const latencies: number[] = [];
  const seqsByClient = new Map<number, Set<number>>();
  const everySeq = new Set<number>();

  for (const client of clients) {
    const seen = new Set<number>();
    for (const sample of client.samples) {
      if (sample.at < from || sample.at > to) continue;
      latencies.push(sample.latency);
      seen.add(sample.seq);
      everySeq.add(sample.seq);
    }
    seqsByClient.set(client.id, seen);
  }
  latencies.sort((a, b) => a - b);

  // A client that was connected before the window opened is owed every ball
  // broadcast inside it.
  let missed = 0;
  for (const client of clients) {
    if (!client.open || client.connectedAt > from) continue;
    const seen = seqsByClient.get(client.id) ?? new Set<number>();
    for (const seq of everySeq) if (!seen.has(seq)) missed += 1;
  }

  return {
    deliveries: latencies.length,
    p50: percentile(latencies, 0.5),
    p95: percentile(latencies, 0.95),
    p99: percentile(latencies, 0.99),
    max: latencies[latencies.length - 1] ?? 0,
    overOneSecond: latencies.filter((value) => value > 1_000).length,
    missed,
    duplicates: clients.reduce((sum, client) => sum + client.duplicates, 0),
    outOfOrder: clients.reduce((sum, client) => sum + client.outOfOrder, 0),
    closedEarly: clients.filter((client) => client.closedEarly).length,
  };
}

function pad(value: string | number, width: number): string {
  return String(value).padStart(width);
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const base = httpBase(options.url);
  const token = await adminToken(base, options);
  const auth = { authorization: `Bearer ${token}` };

  console.log(
    `Ramp: ${options.steps.join(' -> ')} clients, ${options.holdMs / 1_000}s a step, against ` +
      `${options.url} (match ${options.matchId}, mode ${options.mode})`,
  );

  let previousDuplicates = 0;
  let previousOutOfOrder = 0;

  /** Resets the counters, holds for one step, and reads both sides. */
  const measure = async (clientCount: number, intervalMs: number): Promise<StepResult> => {
    const connected = clients.filter((client) => client.open).length;
    // Only the coming window is measured, so last step's samples are dropped:
    // thousands of clients holding every ball of the run is memory this
    // machine would rather give to the server.
    for (const client of clients) client.samples.length = 0;
    await tryFetch(`${base}/api/metrics/reset`, { method: 'POST', headers: auth });

    const from = Date.now();
    await new Promise((resolve) => setTimeout(resolve, options.holdMs));
    const to = Date.now();

    let server: ServerMetrics | null = null;
    try {
      const response = await tryFetch(`${base}/api/metrics`, { headers: auth });
      server = response ? ((await response.json()) as ServerMetrics) : null;
    } catch {
      server = null;
    }

    const window = windowStats(from, to);
    const result: StepResult = {
      clients: clientCount,
      intervalMs,
      connected,
      ...window,
      duplicates: window.duplicates - previousDuplicates,
      outOfOrder: window.outOfOrder - previousOutOfOrder,
      server,
    };
    previousDuplicates = window.duplicates;
    previousOutOfOrder = window.outOfOrder;

    console.log(
      `  ${pad(clientCount, 5)} clients  ${pad(intervalMs, 5)}ms/ball  connected ${pad(connected, 5)}  ` +
        `p50 ${pad(result.p50, 5)}ms  p95 ${pad(result.p95, 6)}ms  missed ${pad(result.missed, 4)}  ` +
        `fanout p95 ${pad(fanoutP95(server), 7)}ms  lag p95 ${pad(lagP95(server), 6)}ms  ` +
        `rss ${pad(rssMb(server), 6)}MB  cpu ${pad(cpuPercent(server), 5)}%`,
    );
    return result;
  };

  const setSpeed = async (intervalMs: number): Promise<void> => {
    await tryFetch(`${base}/api/matches/${options.matchId}/simulate`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'speed', intervalMs }),
    });
  };

  // Ladder one: more and more fans, at the match's own ball rate.
  const results: StepResult[] = [];
  const baseInterval = options.speeds[0] ?? 2_500;
  for (const step of options.steps) {
    const toAdd = step - clients.length;
    if (toAdd > 0) {
      // Opened in batches so the accept queue is not the thing being measured.
      for (let added = 0; added < toAdd; added += 200) {
        const since = await latestSeq(base, options.matchId);
        addClients(socketUrl(options, since), Math.min(200, toAdd - added));
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
    await waitForConnections(step);
    // Let the replay finish and the sockets settle before the measured window.
    await new Promise((resolve) => setTimeout(resolve, options.settleMs));
    results.push(await measure(step, baseInterval));
  }

  // Ladder two: the same crowd, balls arriving faster and faster. A ball every
  // 250 ms to 3,000 sockets puts as many frames a second through the fan-out as
  // a ball every 2.5 s to 30,000, which is how this laptop can say anything
  // about a crowd it has no memory to hold.
  const speedResults: StepResult[] = [];
  if (options.speeds.length > 0) {
    const top = options.steps[options.steps.length - 1] ?? clients.length;
    for (const intervalMs of options.speeds) {
      await setSpeed(intervalMs);
      await new Promise((resolve) => setTimeout(resolve, options.settleMs));
      speedResults.push(await measure(top, intervalMs));
    }
    await setSpeed(baseInterval);
  }

  for (const client of clients) client.socket.close();
  await new Promise((resolve) => setTimeout(resolve, 500));

  const table = (rows: StepResult[], title: string): void => {
    if (rows.length === 0) return;
    console.log('');
    console.log('='.repeat(116));
    console.log(`  ${title} (${options.label}, mode ${options.mode})`);
    console.log('='.repeat(116));
    console.log(
      '  clients  ms/ball  conn   p50     p95     p99     max   >1s  missed  dup  ooo  closed  fanout p95   per socket  loop max    rss   cpu%',
    );
    for (const row of rows) {
      const fanout = fanoutP95(row.server);
      const perSocket = row.connected > 0 ? Math.round((fanout / row.connected) * 1_000) : 0;
      console.log(
        `  ${pad(row.clients, 7)}  ${pad(row.intervalMs, 7)}  ${pad(row.connected, 4)}  ${pad(row.p50, 4)}ms  ` +
          `${pad(row.p95, 4)}ms  ${pad(row.p99, 4)}ms  ${pad(row.max, 4)}ms  ${pad(row.overOneSecond, 3)}  ` +
          `${pad(row.missed, 6)}  ${pad(row.duplicates, 3)}  ${pad(row.outOfOrder, 3)}  ${pad(row.closedEarly, 6)}  ` +
          `${pad(fanout, 8)}ms  ${pad(perSocket, 8)}us  ${pad(lagMax(row.server), 6)}ms  ` +
          `${pad(rssMb(row.server), 5)}MB  ${pad(cpuPercent(row.server), 5)}`,
      );
    }
    console.log('='.repeat(116));
  };

  table(results, 'More fans, same ball rate');
  table(speedResults, 'Same crowd, faster balls');

  // "Broken" means a fan waited more than a second for a ball, or the feed was
  // wrong: missed or out of order. p99 and the count over a second catch a
  // stall that a p95 can still hide.
  const broke = [...results, ...speedResults].find(
    (row) => row.p95 > 1_000 || row.p99 > 1_000 || row.overOneSecond > 0 || row.missed > 0 || row.outOfOrder > 0,
  );
  console.log(
    broke
      ? `  First step that broke: ${broke.clients} clients at ${broke.intervalMs} ms a ball ` +
          `(p95 ${broke.p95} ms, p99 ${broke.p99} ms, ${broke.overOneSecond} deliveries over 1 s, ` +
          `missed ${broke.missed}, out of order ${broke.outOfOrder})`
      : '  No step crossed 1 s and nothing was missed.',
  );

  if (options.jsonPath) {
    const { writeFile } = await import('node:fs/promises');
    await writeFile(
      options.jsonPath,
      `${JSON.stringify(
        { label: options.label, mode: options.mode, holdMs: options.holdMs, results, speedResults },
        null,
        2,
      )}\n`,
      'utf8',
    );
    console.log(`  Written to ${options.jsonPath}`);
  }
}

main().catch((err: Error) => {
  console.error('ramp failed:', err.message);
  process.exit(1);
});
