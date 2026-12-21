/**
 * WebSocket load test.
 *
 * Opens N clients against a live feed, measures how long each ball takes to
 * reach each client, and reports p50/p95/max along with any ball that arrived
 * out of order or never arrived at all.
 *
 *   npm run loadtest -- --url ws://localhost:4000/ws --clients 50
 *
 * `--mode lite` runs the same test over the Data Saver encoding, which keeps
 * `type: "ball"` and `seq` and so is measured exactly the same way.
 *
 * `--react` signs up one fan per client and has every one of them tap a reaction
 * on every ball, to show that a tapping crowd does not slow the feed down.
 */
import WebSocket from 'ws';

interface Options {
  url: string;
  clients: number;
  durationMs: number;
  matchId: string;
  since: number;
  mode: 'full' | 'lite';
  react: boolean;
  quiet: boolean;
}

function parseArgs(argv: string[]): Options {
  const options: Options = {
    url: 'ws://localhost:4000/ws',
    clients: 50,
    durationMs: 60_000,
    matchId: 'demo',
    since: 0,
    mode: 'full',
    react: false,
    quiet: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = argv[i + 1];
    switch (arg) {
      case '--url':
        if (value) options.url = value;
        i += 1;
        break;
      case '--clients':
        if (value) options.clients = Math.max(1, Number(value));
        i += 1;
        break;
      case '--duration':
        // Seconds on the command line, milliseconds inside.
        if (value) options.durationMs = Math.max(1, Number(value)) * 1_000;
        i += 1;
        break;
      case '--match':
      case '--matchId':
        if (value) options.matchId = value;
        i += 1;
        break;
      case '--since':
        if (value) options.since = Math.max(0, Number(value));
        i += 1;
        break;
      case '--mode':
        if (value === 'lite' || value === 'full') options.mode = value;
        i += 1;
        break;
      case '--lite':
        options.mode = 'lite';
        break;
      case '--react':
        options.react = true;
        break;
      case '--quiet':
        options.quiet = true;
        break;
      default:
        break;
    }
  }
  return options;
}

function buildUrl(options: Options): string {
  const url = new URL(options.url);
  if (!url.searchParams.has('matchId')) url.searchParams.set('matchId', options.matchId);
  if (!url.searchParams.has('since')) url.searchParams.set('since', String(options.since));
  if (options.mode === 'lite') url.searchParams.set('mode', 'lite');
  return url.toString();
}

/** The REST base that matches the socket URL, for signup and reactions. */
function httpBase(wsUrl: string): string {
  const url = new URL(wsUrl);
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
  url.pathname = '';
  url.search = '';
  return url.toString().replace(/\/$/, '');
}

const REACTIONS = ['\u{1F525}', '\u{1F631}', '\u{1F44F}', '\u{1F602}', '\u{1F494}'];

/** One throwaway fan per client, so each has its own reaction allowance. */
async function signUpFans(base: string, count: number): Promise<(string | null)[]> {
  const run = Math.random().toString(36).slice(2, 8);
  const tokens: (string | null)[] = [];
  for (let i = 0; i < count; i += 1) {
    try {
      const response = await fetch(`${base}/api/auth/signup`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: `loadtest-${run}-${i}@example.com`,
          password: 'loadtest-password-1',
          name: `Load fan ${i}`,
        }),
      });
      const data = (await response.json()) as { token?: string };
      tokens.push(data.token ?? null);
    } catch {
      tokens.push(null);
    }
  }
  return tokens;
}

function percentile(sorted: number[], fraction: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index] as number;
}

interface ClientStats {
  id: number;
  seqs: number[];
  latencies: number[];
  outOfOrder: number;
  replayed: number;
  bytes: number;
  connected: boolean;
  errors: string[];
  token: string | null;
  reactionsSent: number;
  reactionsFailed: number;
}

interface BallMessage {
  type: string;
  seq?: number;
  /** Set on balls replayed from the database when a client connects. */
  replay?: boolean;
  ball?: { timestamp?: string };
  /** Data Saver: the replay marker and the timestamp, in their short form. */
  rp?: 1;
  t?: number;
}

/** When the ball was bowled, whichever encoding carried it. */
function sentAtOf(message: BallMessage): number {
  if (typeof message.t === 'number') return message.t;
  return message.ball?.timestamp ? Date.parse(message.ball.timestamp) : NaN;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const target = buildUrl(options);
  const base = httpBase(options.url);
  const tokens = options.react ? await signUpFans(base, options.clients) : [];
  if (options.react) {
    console.log(`Reactions on: ${tokens.filter(Boolean).length}/${options.clients} fans signed up`);
  }

  console.log(
    `Load test: ${options.clients} clients against ${target} for ${options.durationMs / 1000}s` +
      (options.mode === 'lite' ? ' (Data Saver)' : ''),
  );

  const stats: ClientStats[] = [];
  const sockets: WebSocket[] = [];

  for (let i = 0; i < options.clients; i += 1) {
    const clientStats: ClientStats = {
      id: i,
      seqs: [],
      latencies: [],
      outOfOrder: 0,
      replayed: 0,
      bytes: 0,
      connected: false,
      errors: [],
      token: tokens[i] ?? null,
      reactionsSent: 0,
      reactionsFailed: 0,
    };
    stats.push(clientStats);

    const socket = new WebSocket(target);
    sockets.push(socket);

    socket.on('open', () => {
      clientStats.connected = true;
    });

    socket.on('message', (raw) => {
      const receivedAt = Date.now();
      const text = String(raw);
      clientStats.bytes += Buffer.byteLength(text);
      let message: BallMessage;
      try {
        message = JSON.parse(text) as BallMessage;
      } catch {
        clientStats.errors.push('unparseable message');
        return;
      }
      if (message.type !== 'ball' || typeof message.seq !== 'number') return;

      const previous = clientStats.seqs[clientStats.seqs.length - 1];
      if (previous !== undefined && message.seq <= previous) clientStats.outOfOrder += 1;
      clientStats.seqs.push(message.seq);

      // Balls replayed from the database were bowled before this client existed,
      // so their age is not a measure of live delivery latency.
      if (message.replay || message.rp) {
        clientStats.replayed += 1;
        return;
      }

      const sentAt = sentAtOf(message);
      if (Number.isFinite(sentAt)) clientStats.latencies.push(receivedAt - sentAt);

      // One tap per fan per ball, fired and forgotten: the point is to load the
      // server while the next balls are going out.
      if (options.react && clientStats.token && message.seq !== undefined) {
        const emoji = REACTIONS[Math.floor(Math.random() * REACTIONS.length)] as string;
        void fetch(`${base}/api/matches/${options.matchId}/react`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${clientStats.token}`,
          },
          body: JSON.stringify({ seq: message.seq, emoji }),
        })
          .then((response) => {
            if (response.ok) clientStats.reactionsSent += 1;
            else clientStats.reactionsFailed += 1;
          })
          .catch(() => {
            clientStats.reactionsFailed += 1;
          });
      }
    });

    socket.on('error', (err: Error) => clientStats.errors.push(err.message));
  }

  const progress = options.quiet
    ? null
    : setInterval(() => {
        const received = stats.reduce((sum, client) => sum + client.seqs.length, 0);
        const live = stats.filter((client) => client.connected).length;
        process.stdout.write(`  ${live}/${options.clients} connected, ${received} balls received\r`);
      }, 2_000);

  await new Promise((resolve) => setTimeout(resolve, options.durationMs));
  if (progress) clearInterval(progress);
  for (const socket of sockets) socket.close();
  await new Promise((resolve) => setTimeout(resolve, 300));

  report(stats, options);
}

function report(stats: ClientStats[], options: Options): void {
  const allLatencies = stats.flatMap((client) => client.latencies).sort((a, b) => a - b);
  const connected = stats.filter((client) => client.connected).length;

  // Every seq any client saw: the set each client should have received in full.
  const expected = new Set<number>();
  for (const client of stats) for (const seq of client.seqs) expected.add(seq);
  const expectedSorted = [...expected].sort((a, b) => a - b);

  let missing = 0;
  let duplicates = 0;
  let outOfOrder = 0;
  const laggards: string[] = [];

  for (const client of stats) {
    const seen = new Set(client.seqs);
    duplicates += client.seqs.length - seen.size;
    outOfOrder += client.outOfOrder;
    // A client that joined late is only expected to have balls from its first one on.
    const first = client.seqs[0];
    if (first === undefined) {
      if (expectedSorted.length > 0) laggards.push(`client ${client.id} received nothing`);
      continue;
    }
    const owed = expectedSorted.filter((seq) => seq >= first);
    const gaps = owed.filter((seq) => !seen.has(seq));
    missing += gaps.length;
    if (gaps.length > 0) laggards.push(`client ${client.id} missed ${gaps.length}`);
  }

  const overOneSecond = allLatencies.filter((value) => value > 1_000).length;

  console.log('\n');
  console.log('='.repeat(56));
  console.log('  Krikbuzz Live load test');
  console.log('='.repeat(56));
  console.log(`  mode                   ${options.mode}${options.react ? ' + reactions' : ''}`);
  console.log(`  clients requested      ${options.clients}`);
  console.log(`  clients connected      ${connected}`);
  console.log(`  distinct balls         ${expectedSorted.length}`);
  console.log(`  live deliveries        ${allLatencies.length}`);
  console.log(`  replayed on connect    ${stats.reduce((sum, c) => sum + c.replayed, 0)}`);
  const bytes = stats.reduce((sum, c) => sum + c.bytes, 0);
  console.log(
    `  bytes received         ${bytes} (${Math.round(bytes / Math.max(1, connected))} a client)`,
  );
  if (options.react) {
    console.log(
      `  reactions accepted     ${stats.reduce((sum, c) => sum + c.reactionsSent, 0)}` +
        ` (rejected ${stats.reduce((sum, c) => sum + c.reactionsFailed, 0)})`,
    );
  }
  console.log('-'.repeat(56));
  console.log(`  latency p50            ${percentile(allLatencies, 0.5)} ms`);
  console.log(`  latency p95            ${percentile(allLatencies, 0.95)} ms`);
  console.log(`  latency p99            ${percentile(allLatencies, 0.99)} ms`);
  console.log(`  latency max            ${allLatencies[allLatencies.length - 1] ?? 0} ms`);
  console.log(`  over 1000 ms           ${overOneSecond}`);
  console.log('-'.repeat(56));
  console.log(`  missed balls           ${missing}`);
  console.log(`  duplicate balls        ${duplicates}`);
  console.log(`  out of order           ${outOfOrder}`);
  const errors = stats.flatMap((client) => client.errors);
  console.log(`  socket errors          ${errors.length}`);
  console.log('='.repeat(56));

  for (const line of laggards.slice(0, 10)) console.log(`  ! ${line}`);
  for (const error of [...new Set(errors)].slice(0, 5)) console.log(`  ! ${error}`);

  const passed =
    missing === 0 &&
    duplicates === 0 &&
    outOfOrder === 0 &&
    connected === options.clients &&
    overOneSecond === 0;
  console.log(passed ? '  RESULT: pass' : '  RESULT: see the numbers above');
  process.exit(passed ? 0 : 1);
}

main().catch((err: Error) => {
  console.error('load test failed:', err.message);
  process.exit(1);
});
