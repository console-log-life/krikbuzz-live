import { env } from '../config/env.js';
import { logger } from '../util/logger.js';
import { Commentary } from '../models/commentary.js';
import type { BallPayload } from '../models/ball.js';
import { completeOrFallback } from '../llm/index.js';
import { eventBus } from '../bus/eventBus.js';
import { hub } from '../ws/hub.js';
import { checkNumbers } from './guardrail.js';
import { ballFacts, isNotable } from './commentaryFacts.js';
import { commentaryBatcher } from './commentaryBatch.js';
import {
  LANGUAGE_INSTRUCTIONS,
  templateLineFor,
  type Lang,
} from './commentaryTemplates.js';

export { LANGUAGES, LANGUAGE_LABELS, isLang, templateLineFor, type Lang } from './commentaryTemplates.js';
export { ballFacts, isNotable } from './commentaryFacts.js';

/**
 * The English template line for a ball. Kept as its own export because it is the
 * default the whole feed falls back to.
 */
export function templateLine(ball: BallPayload): string {
  return templateLineFor(ball, 'en');
}

const SYSTEM_PROMPT = [
  'You are a cricket commentator writing one line about a single delivery.',
  'Use ONLY the facts in the JSON you are given. Never mention players, teams,',
  'tournaments, records or history that are not in it. Never invent numbers.',
  'Reply with one sentence, at most 25 words, no quotes, no emoji.',
].join(' ');

export async function generateCommentary(
  ball: BallPayload,
  lang: Lang = 'en',
): Promise<{ text: string; source: 'llm' | 'template' }> {
  const facts = ballFacts(ball);
  const fallback = () => templateLineFor(ball, lang);

  const outcome = await completeOrFallback(
    {
      messages: [
        { role: 'system', content: `${SYSTEM_PROMPT} ${LANGUAGE_INSTRUCTIONS[lang]}` },
        { role: 'user', content: JSON.stringify(facts) },
      ],
      temperature: 0.7,
      maxTokens: 110,
      timeoutMs: env.commentaryTimeoutMs,
      label: 'commentary',
    },
    (text) => {
      const line = text.trim().replace(/^["']|["']$/g, '').split('\n')[0] ?? '';
      if (line.length < 5) throw new Error('commentary too short');
      return line.slice(0, 240);
    },
    fallback,
  );

  if (outcome.source !== 'llm') return { text: fallback(), source: 'template' };

  // The same guardrail the Ask feature uses: a number that is not in the ball's
  // own data cannot appear in the line.
  const check = checkNumbers(outcome.value, facts);
  if (!check.ok) {
    logger.warn('commentary rejected by the guardrail', {
      seq: ball.seq,
      lang,
      unsupported: check.unsupported,
    });
    return { text: fallback(), source: 'template' };
  }

  return { text: outcome.value, source: 'llm' };
}

/**
 * A single-file queue that runs after the ball has already gone out. The
 * simulator calls `enqueueCommentary` and returns immediately, so nothing in
 * this file can delay the feed.
 *
 * One line is produced per ball per language in use — never per fan. English is
 * always produced because it is the stored history and the default for any client
 * that does not ask for anything else; every other language is produced only while
 * at least one connected fan is reading it.
 *
 * The line written here is the template. Every ball is then handed to
 * `commentaryBatcher`, which asks the model for all of them at once and pushes
 * a replacement when a line passes the guardrail; see `commentaryBatch.ts`.
 */
class CommentaryQueue {
  private readonly pending: BallPayload[] = [];
  private draining = false;
  private readonly maxPending = 60;

  push(ball: BallPayload): void {
    if (this.pending.length >= this.maxPending) {
      // Under pressure, drop the oldest line rather than grow without bound.
      this.pending.shift();
    }
    this.pending.push(ball);
    if (!this.draining) void this.drain();
  }

  get size(): number {
    return this.pending.length;
  }

  /** Waits for the queued lines to be written, up to a limit. For shutdown. */
  async settle(timeoutMs = 3_000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while ((this.pending.length > 0 || this.draining) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return this.pending.length === 0 && !this.draining;
  }

  /** English, plus whatever the connected fans are actually reading. */
  languagesFor(matchId: string): Lang[] {
    const active = new Set<Lang>(['en']);
    for (const lang of hub.activeLanguages(matchId)) active.add(lang);
    return [...active];
  }

  private async drain(): Promise<void> {
    this.draining = true;
    try {
      while (this.pending.length > 0) {
        const ball = this.pending.shift();
        if (!ball) break;
        const notable = isNotable(ball);

        for (const lang of this.languagesFor(ball.matchId)) {
          try {
            // The template goes out now, so every ball has a line immediately.
            // The model line for this ball is written by the next batch and
            // replaces this one on the page when it arrives.
            const text = templateLineFor(ball, lang);
            await Commentary.updateOne(
              { matchId: ball.matchId, ballSeq: ball.seq, lang },
              { $set: { text, source: 'template' } },
              { upsert: true },
            );
            eventBus.publishEvent(ball.matchId, {
              type: 'commentary',
              matchId: ball.matchId,
              ballSeq: ball.seq,
              text,
              source: 'template',
              lang,
              notable,
            });
            commentaryBatcher.add(ball, lang);
          } catch (err) {
            logger.warn('commentary failed', {
              seq: ball.seq,
              lang,
              error: (err as Error).message,
            });
          }
        }
      }
    } finally {
      this.draining = false;
    }
  }
}

export const commentaryQueue = new CommentaryQueue();

export function enqueueCommentary(ball: BallPayload): void {
  commentaryQueue.push(ball);
}
