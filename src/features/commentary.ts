import { env } from '../config/env.js';
import { logger } from '../util/logger.js';
import { Commentary } from '../models/commentary.js';
import type { BallPayload } from '../models/ball.js';
import { completeOrFallback } from '../llm/index.js';
import { eventBus } from '../bus/eventBus.js';
import { hub } from '../ws/hub.js';
import { checkNumbers } from './guardrail.js';
import {
  LANGUAGE_INSTRUCTIONS,
  templateLineFor,
  type Lang,
} from './commentaryTemplates.js';

export { LANGUAGES, LANGUAGE_LABELS, isLang, templateLineFor, type Lang } from './commentaryTemplates.js';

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

/** Exactly what the model is allowed to know about the ball. */
export function ballFacts(ball: BallPayload): Record<string, unknown> {
  return {
    over: `${ball.over}.${ball.ballInOver}`,
    bowler: ball.bowler,
    batter: ball.batter,
    runsOffBat: ball.runsBat,
    extras: ball.extras,
    wicket: ball.wicket,
    legalDelivery: ball.isLegal,
    scoreAfterBall: ball.score,
    battingTeam: ball.battingTeam,
  };
}

/** A ball worth a line even on a metered connection: a wicket or a boundary. */
export function isNotable(ball: BallPayload): boolean {
  return Boolean(ball.wicket) || ball.runsBat === 4 || ball.runsBat === 6;
}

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

/** The last legal ball of an over: 1 to 6, extras keeping the number they were bowled at. */
function isLastOfOver(ball: BallPayload): boolean {
  return ball.isLegal && ball.ballInOver >= 6;
}

/**
 * Decides which balls the model is allowed to write about.
 *
 * Groq's free tier allows ten requests a minute for the whole app. A ball every
 * 2.5 seconds is twenty-four commentary calls a minute on its own, before
 * moderation and Ask the match take their share, so the model cannot write
 * every line and pretending otherwise just buys 429s and fallbacks.
 *
 * It writes one line an over instead, spent on the first wicket or boundary of
 * that over — the ball anyone would want a real line for — or on the over's
 * last ball if nothing happened. A rolling per-minute ceiling sits behind that,
 * so a shorter BALL_INTERVAL_MS cannot push the rate past the limit either.
 * Every other ball gets the template, which is what the feed has always shown
 * when the model is unavailable.
 */
export class CommentaryBudget {
  private readonly spentOvers = new Map<string, number>();
  private recent: number[] = [];

  constructor(private readonly maxPerMinute: number = env.commentaryModelRpm) {}

  allow(ball: BallPayload, lang: Lang, now = Date.now()): boolean {
    if (this.maxPerMinute <= 0) return false;
    if (!isNotable(ball) && !isLastOfOver(ball)) return false;

    const key = `${ball.matchId}:${lang}:${ball.cycle}:${ball.innings}:${ball.over}`;
    if (this.spentOvers.has(key)) return false;

    this.recent = this.recent.filter((at) => now - at < 60_000);
    if (this.recent.length >= this.maxPerMinute) return false;

    this.recent.push(now);
    this.spentOvers.set(key, now);
    this.forget(now);
    return true;
  }

  /** Overs already bowled cannot come round again; keep the map from growing. */
  private forget(now: number): void {
    if (this.spentOvers.size <= 240) return;
    for (const [key, at] of this.spentOvers) {
      if (now - at > 600_000) this.spentOvers.delete(key);
    }
  }
}

/**
 * A single-file queue that runs after the ball has already gone out. The
 * simulator calls `enqueueCommentary` and returns immediately, so a slow model
 * can never delay the feed; at worst a line arrives a moment after its ball.
 *
 * One line is produced per ball per language in use — never per fan. English is
 * always produced because it is the stored history and the default for any client
 * that does not ask for anything else; every other language is produced only while
 * at least one connected fan is reading it.
 */
class CommentaryQueue {
  private readonly pending: BallPayload[] = [];
  private draining = false;
  private readonly maxPending = 60;
  private readonly budget = new CommentaryBudget();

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
            const { text, source } = this.budget.allow(ball, lang)
              ? await generateCommentary(ball, lang)
              : { text: templateLineFor(ball, lang), source: 'template' as const };
            await Commentary.updateOne(
              { matchId: ball.matchId, ballSeq: ball.seq, lang },
              { $set: { text, source } },
              { upsert: true },
            );
            eventBus.publishEvent(ball.matchId, {
              type: 'commentary',
              matchId: ball.matchId,
              ballSeq: ball.seq,
              text,
              source,
              lang,
              notable,
            });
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
