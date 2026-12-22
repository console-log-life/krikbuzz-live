import {
  LANGUAGE_LABELS,
  REACTIONS,
  REACTION_LABELS,
  type Ball,
  type CommentaryLine,
  type Lang,
  type ReactionCounts,
} from '@/lib/types';

/** BCP-47 tags, so a screen reader reads each line with the right voice. */
const SPEECH_TAGS: Record<Lang, string> = { en: 'en', hi: 'hi', hinglish: 'hi-Latn' };

/** The short label a scorer would write in the book. */
function ballLabel(ball: Ball): string {
  if (ball.wicket) return 'W';
  if (ball.extras.type === 'wide') return `${ball.extras.runs}wd`;
  if (ball.extras.type === 'no-ball') return `${ball.runsBat + ball.extras.runs}nb`;
  if (ball.extras.type === 'bye') return `${ball.extras.runs}b`;
  if (ball.extras.type === 'leg-bye') return `${ball.extras.runs}lb`;
  return String(ball.runsBat);
}

function labelStyle(ball: Ball): string {
  if (ball.wicket) return 'bg-red-600 text-white';
  if (ball.runsBat === 6) return 'bg-pitch-500 text-white';
  if (ball.runsBat === 4) return 'bg-pitch-600 text-white';
  if (ball.extras.type) return 'bg-amber-500/80 text-ink-900';
  return 'bg-white/10 text-pitch-50';
}

/** A plain sentence describing the ball, for the live region and screen readers. */
export function describeBall(ball: Ball): string {
  const over = `${ball.over}.${ball.ballInOver}`;
  if (ball.wicket) {
    return `Over ${over}: wicket, ${ball.wicket.playerOut} ${ball.wicket.kind.replace(/-/g, ' ')}. ${ball.score.runs} for ${ball.score.wickets}.`;
  }
  if (ball.extras.type) {
    return `Over ${over}: ${ball.extras.type}, ${ball.extras.runs} run${ball.extras.runs === 1 ? '' : 's'}. ${ball.score.runs} for ${ball.score.wickets}.`;
  }
  return `Over ${over}: ${ball.runsBat} run${ball.runsBat === 1 ? '' : 's'}. ${ball.score.runs} for ${ball.score.wickets}.`;
}

/** The crowd's reactions to one ball, loudest first. Hidden when nobody tapped. */
function BallReactions({ counts }: { counts: ReactionCounts | undefined }) {
  if (!counts) return null;
  const shown = REACTIONS.map((emoji) => ({ emoji, count: counts[emoji] ?? 0 }))
    .filter((entry) => entry.count > 0)
    .sort((a, b) => b.count - a.count);
  if (shown.length === 0) return null;

  return (
    <ul className="mt-1 flex flex-wrap gap-1.5" aria-label="Crowd reactions to this ball">
      {shown.map(({ emoji, count }) => (
        <li
          key={emoji}
          className="rounded-full bg-white/5 px-1.5 text-xs tabular-nums text-white/60"
        >
          <span aria-hidden="true">{emoji}</span>
          <span className="sr-only">{REACTION_LABELS[emoji]}</span> {count}
        </li>
      ))}
    </ul>
  );
}

interface Props {
  balls: Ball[];
  commentary: Record<number, CommentaryLine>;
  loading: boolean;
  lang?: Lang;
  commentaryLoading?: boolean;
  /** The crowd's reactions, by ball seq. */
  reactions?: Record<number, ReactionCounts>;
}

export function BallFeed({
  balls,
  commentary,
  loading,
  lang = 'en',
  commentaryLoading = false,
  reactions = {},
}: Props) {
  const feed = [...balls].reverse();
  const latest = balls[balls.length - 1];

  return (
    <section className="card" aria-label="Ball by ball feed">
      <div className="mb-3 flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-white/60">Ball by ball</h2>
        <span className="text-xs text-white/60">
          {commentaryLoading ? 'Loading commentary\u2026' : `${LANGUAGE_LABELS[lang]} commentary`}
        </span>
      </div>

      {/* New balls are announced politely, without stealing focus. */}
      <p className="sr-only-live" aria-live="polite" aria-atomic="true">
        {latest ? describeBall(latest) : ''}
      </p>

      {loading ? (
        <ul className="space-y-2" aria-busy="true">
          {[0, 1, 2, 3].map((key) => (
            <li key={key} className="skeleton h-12 w-full" />
          ))}
        </ul>
      ) : feed.length === 0 ? (
        <p className="text-sm text-white/50">
          No deliveries yet. The first ball will appear here the moment it is bowled.
        </p>
      ) : (
        <ol className="space-y-2">
          {feed.map((ball) => (
            <li key={ball.seq} id={`ball-${ball.seq}`} className="flex scroll-mt-24 gap-3">
              <span
                className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold tabular-nums ${labelStyle(ball)}`}
                aria-hidden="true"
              >
                {ballLabel(ball)}
              </span>
              <div className="min-w-0">
                <p className="text-xs text-white/50 tabular-nums">
                  {ball.over}.{ball.ballInOver} · {ball.bowler} to {ball.batter} ·{' '}
                  {ball.score.runs}/{ball.score.wickets}
                </p>
                <p className="text-sm" lang={SPEECH_TAGS[commentary[ball.seq]?.lang ?? lang]}>
                  {commentary[ball.seq]?.text ?? describeBall(ball)}
                </p>
                <BallReactions counts={reactions[ball.seq]} />
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
