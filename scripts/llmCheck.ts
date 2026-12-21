/**
 * Real-provider check.
 *
 * Calls the configured model once for each AI feature and prints what came back,
 * which path it took (the model or the template fallback), and how long it took.
 * Nothing here is part of `npm test`: the test suite never leaves the machine.
 *
 *   npm run llm:check
 *
 * Needs GROQ_API_KEY and a database with some balls in it (start the server once
 * and let the demo match run for an over or two).
 */
import mongoose from 'mongoose';
import { env } from '../src/config/env.js';
import { connectMongo, disconnectMongo } from '../src/db/mongo.js';
import { isLlmConfigured, getLlmProvider } from '../src/llm/index.js';
import { Ball, toBallPayload, type BallPayload } from '../src/models/ball.js';
import { Match } from '../src/models/match.js';
import { generateCommentary, LANGUAGES } from '../src/features/commentary.js';
import { moderateChat } from '../src/features/moderation.js';
import { askMatch, REFUSAL } from '../src/features/ask.js';
import { recapSince } from '../src/services/catchupService.js';
import { summariseInnings } from '../src/features/inningsSummary.js';
import { Simulator } from '../src/sim/simulator.js';

interface Row {
  check: string;
  path: 'llm' | 'template' | 'fallback' | 'n/a';
  ms: number;
  detail: string;
}

const rows: Row[] = [];

function record(check: string, path: Row['path'], ms: number, detail: string): void {
  rows.push({ check, path, ms, detail });
  const mark = path === 'llm' ? 'model ' : path === 'n/a' ? 'skipped' : 'template';
  console.log(`\n[${mark}] ${check}  (${ms} ms)`);
  console.log(`  ${detail}`);
}

async function timed<T>(run: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const start = Date.now();
  const value = await run();
  return { value, ms: Date.now() - start };
}

/** A real ball from the database, or a hand-made one if the match is empty. */
async function sampleBall(): Promise<BallPayload> {
  const stored = await Ball.findOne({ matchId: env.demoMatchId, wicket: { $ne: null } })
    .sort({ seq: -1 })
    .lean();
  const any = stored ?? (await Ball.findOne({ matchId: env.demoMatchId }).sort({ seq: -1 }).lean());
  if (any) return toBallPayload(any);

  return {
    matchId: env.demoMatchId,
    seq: 1,
    cycle: 1,
    innings: 1,
    over: 4,
    ballInOver: 3,
    isLegal: true,
    runsBat: 6,
    extras: { type: null, runs: 0 },
    wicket: null,
    batter: 'R. Deshmukh',
    nonStriker: 'M. Pillai',
    bowler: 'E. Dcosta',
    battingTeam: 'Gwalior Gladiators',
    bowlingTeam: 'Konkan Kings',
    timestamp: new Date().toISOString(),
    score: { runs: 52, wickets: 1, overs: '4.3', runRate: 11.56 },
  } as BallPayload;
}

async function main(): Promise<void> {
  if (!isLlmConfigured()) {
    console.log(
      'GROQ_API_KEY is not set, so there is nothing to check: every AI feature is\n' +
        'running on its template fallback. Set the key in .env and run this again.',
    );
    return;
  }

  console.log(`Provider: ${getLlmProvider().name} · model ${env.groqModel} · timeout ${env.llmTimeoutMs} ms`);
  await connectMongo();

  const ball = await sampleBall();
  console.log(
    `Sample ball: seq ${ball.seq}, ${ball.bowler} to ${ball.batter}, ${ball.score.runs}/${ball.score.wickets} after ${ball.score.overs}`,
  );

  // 1. Commentary, in each language.
  for (const lang of LANGUAGES) {
    const { value, ms } = await timed(() => generateCommentary(ball, lang));
    record(`commentary (${lang})`, value.source === 'llm' ? 'llm' : 'template', ms, value.text);
  }

  // 2. Moderation: one clean line, one that should be refused.
  const clean = await timed(() => moderateChat('What a shot from Deshmukh, brilliant timing.'));
  record(
    'moderation (clean line)',
    clean.value.source === 'llm' ? 'llm' : 'fallback',
    clean.ms,
    `allowed=${clean.value.allowed} reason="${clean.value.reason}"`,
  );

  const abusive = await timed(() => moderateChat('tu to pura g@andu hai, mar ja'));
  record(
    'moderation (abusive line)',
    abusive.value.source === 'llm' ? 'llm' : 'fallback',
    abusive.ms,
    `allowed=${abusive.value.allowed} reason="${abusive.value.reason}"`,
  );

  // 3. Ask the match: one the data answers, one it cannot.
  const match = await Match.findById(env.demoMatchId).lean();
  if (!match) {
    record('ask', 'n/a', 0, `no match "${env.demoMatchId}" in this database; start the server once`);
  } else {
    const answerable = await timed(() => askMatch(env.demoMatchId, 'What is the score right now?'));
    record(
      'ask (answerable)',
      answerable.value.source === 'llm' ? 'llm' : 'template',
      answerable.ms,
      `tool=${answerable.value.tool ?? 'none'} · ${answerable.value.answer}`,
    );

    const unanswerable = await timed(() =>
      askMatch(env.demoMatchId, 'Who will win the series next year?'),
    );
    const refused = unanswerable.value.answer === REFUSAL;
    record(
      'ask (unanswerable)',
      unanswerable.value.source === 'llm' ? 'llm' : 'template',
      unanswerable.ms,
      `${refused ? 'refused as expected' : 'DID NOT REFUSE'} · ${unanswerable.value.answer}`,
    );
  }

  // 4. Catch-up recap, over the last eight balls.
  const latest = await Ball.findOne({ matchId: env.demoMatchId }).sort({ seq: -1 }).lean();
  if (!latest || latest.seq < 8) {
    record('catch-up recap', 'n/a', 0, 'needs at least eight balls in the database');
  } else {
    const recap = await timed(() => recapSince(env.demoMatchId, latest.seq - 8));
    record(
      'catch-up recap',
      recap.value?.source === 'llm' ? 'llm' : 'template',
      recap.ms,
      recap.value?.text ?? 'no recap produced',
    );
  }

  // 5. Innings summary, rebuilt from the stored balls.
  if (!match) {
    record('innings summary', 'n/a', 0, 'no match to summarise');
  } else {
    const simulator = new Simulator(env.demoMatchId, match.oversPerInnings ?? 20);
    await simulator.init();
    const summary = await timed(() =>
      summariseInnings(env.demoMatchId, match.cycle ?? 1, simulator.innings.innings, simulator.innings),
    );
    record(
      'innings summary',
      summary.value.source === 'llm' ? 'llm' : 'template',
      summary.ms,
      summary.value.highlights.map((line, index) => `${index + 1}. ${line}`).join('\n  '),
    );
  }

  // The report.
  console.log(`\n${'='.repeat(64)}`);
  console.log('  check                      path        latency');
  console.log('-'.repeat(64));
  for (const row of rows) {
    console.log(`  ${row.check.padEnd(26)} ${row.path.padEnd(11)} ${String(row.ms).padStart(6)} ms`);
  }
  console.log('='.repeat(64));
  const onModel = rows.filter((row) => row.path === 'llm').length;
  const fellBack = rows.filter((row) => row.path === 'template' || row.path === 'fallback').length;
  console.log(
    `  ${onModel} answered by the model, ${fellBack} on the template fallback, ` +
      `${rows.filter((row) => row.path === 'n/a').length} skipped.`,
  );
  console.log(
    '  A fallback is not a failure: it means the model was slow, off-format or\n' +
      '  stated a number the data does not support, and the grounded text went out\n' +
      '  instead. Every line above is what a fan would have seen.',
  );
}

main()
  .catch((err: Error) => {
    console.error('llm check failed:', err.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (mongoose.connection.readyState === 1) await disconnectMongo();
  });
