import { env } from '../config/env.js';
import { logger } from '../util/logger.js';
import { Commentary } from '../models/commentary.js';
import type { BallPayload } from '../models/ball.js';
import { completeOrFallback, parseJsonObject } from '../llm/index.js';
import { eventBus } from '../bus/eventBus.js';
import { checkNumbers } from './guardrail.js';
import { ballFacts, isNotable } from './commentaryFacts.js';
import { LANGUAGE_INSTRUCTIONS, type Lang } from './commentaryTemplates.js';

/**
 * Model commentary for every ball, without the feed ever waiting for it.
 *
 * Each ball goes out with its template line the moment it is bowled. The balls
 * that have no model line yet queue up here, and every `COMMENTARY_BATCH_MS`
 * one call asks the model to write all of them at once — one line per `seq`,
 * returned as JSON. Each line is checked by the same number guardrail the Ask
 * feature uses, against that ball's own facts, and an accepted line is stored
 * and pushed to every fan as a `commentary` update, which replaces the template
 * for that `seq` on the page.
 *
 * Why a batch and not one call a ball: a ball every 2.5 seconds is 24 calls a
 * minute, and a free provider key is metered in requests. One call per cycle
 * covers five or six balls for the price of one request, so every ball can have
 * a model line on a key that could never have afforded one call each.
 *
 * Nothing here can lose a ball: a call that fails, a line that is missing from
 * the reply, or a line the guardrail refuses all leave that ball queued for the
 * next cycle, with its template still on screen in the meantime.
 */

/** A ball waiting for its model line. */
interface Waiting {
  ball: BallPayload;
  lang: Lang;
  /** When it was first queued, so the oldest balls are written first. */
  since: number;
  /** Cycles this ball has been in a call without a usable line coming back. */
  attempts: number;
}

/** One line per ball, as the model is asked to return them. */
const SYSTEM_PROMPT = [
  'You are a cricket commentator. You are given a JSON array of deliveries, each with a "seq".',
  'Write ONE sentence about each delivery, using ONLY the facts given for that delivery.',
  'Never mention players, teams, tournaments, records or history that are not in it.',
  'Never invent numbers: every number you write must appear in that delivery\'s own facts.',
  'At most 25 words a sentence, no quotes, no emoji.',
  'Reply with a JSON object whose keys are the "seq" values as strings and whose values are',
  'the sentences, and nothing else. Example: {"41":"...","42":"..."}',
].join(' ');

/** After this many fruitless cycles a ball keeps its template for good. */
const MAX_ATTEMPTS = 3;

/** How long to stand down after the provider says the key is over its rate. */
const RATE_LIMIT_COOLDOWN_MS = 60_000;

export class CommentaryBatcher {
  private readonly waiting = new Map<string, Waiting>();
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private coolingUntil = 0;

  constructor(
    private readonly batchSize: number = env.commentaryBatchSize,
    private readonly everyMs: number = env.commentaryBatchMs,
    /** Dropped oldest-first past this, so a long outage cannot grow the queue. */
    private readonly maxWaiting: number = 240,
  ) {}

  /** Queues a ball whose template line has already gone out. */
  add(ball: BallPayload, lang: Lang, now = Date.now()): void {
    const key = `${ball.matchId}:${lang}:${ball.seq}`;
    if (this.waiting.has(key)) return;
    this.waiting.set(key, { ball, lang, since: now, attempts: 0 });

    while (this.waiting.size > this.maxWaiting) {
      const oldest = this.waiting.keys().next();
      if (oldest.done) break;
      this.waiting.delete(oldest.value);
    }
  }

  get size(): number {
    return this.waiting.size;
  }

  start(): void {
    if (this.timer || this.everyMs <= 0) return;
    this.timer = setInterval(() => void this.runOnce(), this.everyMs);
    this.timer.unref?.();
    logger.info('commentary batch started', {
      everyMs: this.everyMs,
      batchSize: this.batchSize,
    });
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * The balls to write about next: the oldest waiting ball decides the language,
   * and the rest of the batch comes from that language, oldest first. One call
   * covers one language because a line is written in one language.
   */
  private next(): Waiting[] {
    const entries = [...this.waiting.values()].sort((a, b) => a.since - b.since || a.ball.seq - b.ball.seq);
    const first = entries[0];
    if (!first) return [];
    return entries
      .filter((entry) => entry.lang === first.lang && entry.ball.matchId === first.ball.matchId)
      .slice(0, this.batchSize);
  }

  private keyOf(entry: Waiting): string {
    return `${entry.ball.matchId}:${entry.lang}:${entry.ball.seq}`;
  }

  /**
   * One cycle: one model call, then store and push every line that passes the
   * guardrail. Returns what happened, which is what the tests assert on.
   */
  async runOnce(now = Date.now()): Promise<{
    asked: number;
    accepted: number;
    rejected: number;
    failed: boolean;
    skipped?: 'cooling_down' | 'nothing_waiting' | 'already_running';
  }> {
    if (this.running) return { asked: 0, accepted: 0, rejected: 0, failed: false, skipped: 'already_running' };
    if (now < this.coolingUntil) {
      return { asked: 0, accepted: 0, rejected: 0, failed: false, skipped: 'cooling_down' };
    }

    const batch = this.next();
    if (batch.length === 0) {
      return { asked: 0, accepted: 0, rejected: 0, failed: false, skipped: 'nothing_waiting' };
    }

    this.running = true;
    try {
      const lang = batch[0]!.lang;
      const facts = batch.map((entry) => ({ seq: entry.ball.seq, ...ballFacts(entry.ball) }));

      const outcome = await completeOrFallback<Record<string, string>>(
        {
          messages: [
            { role: 'system', content: `${SYSTEM_PROMPT} ${LANGUAGE_INSTRUCTIONS[lang]}` },
            { role: 'user', content: JSON.stringify(facts) },
          ],
          json: true,
          temperature: 0.7,
          // Enough for one sentence a ball, plus room for a reasoning model.
          maxTokens: 60 * batch.length + 80,
          timeoutMs: env.commentaryTimeoutMs,
          label: 'commentary_batch',
        },
        (text) => {
          const parsed = parseJsonObject<Record<string, unknown>>(text);
          const lines: Record<string, string> = {};
          for (const [seq, line] of Object.entries(parsed)) {
            if (typeof line === 'string' && line.trim().length >= 5) lines[seq] = line.trim();
          }
          if (Object.keys(lines).length === 0) throw new Error('no usable lines in the reply');
          return lines;
        },
        () => ({}),
      );

      if (outcome.source !== 'llm') {
        // Rate limited, slow, down or unparseable: every ball keeps its template
        // and stays queued. A rate limit is the one worth standing down for.
        if (/rate limit|429|quota/i.test(outcome.error ?? '')) {
          this.coolingUntil = now + RATE_LIMIT_COOLDOWN_MS;
          logger.warn('commentary batch rate limited; standing down', {
            seconds: RATE_LIMIT_COOLDOWN_MS / 1_000,
            waiting: this.waiting.size,
          });
        }
        for (const entry of batch) entry.attempts += 1;
        this.forget(batch);
        return { asked: batch.length, accepted: 0, rejected: 0, failed: true };
      }

      let accepted = 0;
      let rejected = 0;
      for (const entry of batch) {
        const line = outcome.value[String(entry.ball.seq)];
        if (!line) {
          entry.attempts += 1;
          continue;
        }

        // The same check the single-ball path and Ask use: a number that is not
        // in this ball's own facts means the line is not about this ball.
        const check = checkNumbers(line, ballFacts(entry.ball));
        if (!check.ok) {
          entry.attempts += 1;
          rejected += 1;
          logger.warn('batch commentary rejected by the guardrail', {
            seq: entry.ball.seq,
            lang: entry.lang,
            unsupported: check.unsupported,
          });
          continue;
        }

        await this.publish(entry, line.slice(0, 240));
        this.waiting.delete(this.keyOf(entry));
        accepted += 1;
      }

      this.forget(batch);
      logger.info('commentary batch', {
        asked: batch.length,
        accepted,
        rejected,
        lang,
        waiting: this.waiting.size,
        latencyMs: outcome.latencyMs,
      });
      return { asked: batch.length, accepted, rejected, failed: false };
    } finally {
      this.running = false;
    }
  }

  /** Stores the model line and pushes it out, replacing the template on screen. */
  private async publish(entry: Waiting, text: string): Promise<void> {
    const { ball, lang } = entry;
    await Commentary.updateOne(
      { matchId: ball.matchId, ballSeq: ball.seq, lang },
      { $set: { text, source: 'llm' } },
      { upsert: true },
    );
    eventBus.publishEvent(ball.matchId, {
      type: 'commentary',
      matchId: ball.matchId,
      ballSeq: ball.seq,
      text,
      source: 'llm',
      lang,
      notable: isNotable(ball),
    });
  }

  /** Gives up on a ball the model has had enough chances at. */
  private forget(batch: Waiting[]): void {
    for (const entry of batch) {
      if (entry.attempts >= MAX_ATTEMPTS) this.waiting.delete(this.keyOf(entry));
    }
  }
}

export const commentaryBatcher = new CommentaryBatcher();
