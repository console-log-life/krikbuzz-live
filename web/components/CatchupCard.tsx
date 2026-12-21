'use client';

import type { CatchupRecap } from '@/lib/types';

interface Props {
  recap: CatchupRecap | null;
  onDismiss: () => void;
  onJumpToLatest: () => void;
}

/**
 * "Kya chhoota?" — shown after a reconnect that replayed a stretch of the match.
 * The balls themselves have already been delivered; this only summarises them.
 */
export function CatchupCard({ recap, onDismiss, onJumpToLatest }: Props) {
  if (!recap) return null;

  const { facts } = recap;

  return (
    <section
      className="rounded-xl border border-pitch-500/50 bg-pitch-700/30 p-4"
      aria-label="What you missed"
      role="status"
    >
      <div className="flex items-start justify-between gap-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-pitch-100">
          Kya chhoota?
        </h2>
        <button
          type="button"
          className="text-xs text-pitch-100 underline"
          onClick={onDismiss}
          aria-label="Dismiss the catch-up summary"
        >
          Dismiss
        </button>
      </div>

      <p className="mt-2 text-sm">{recap.text}</p>

      {facts && (
        <dl className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-white/60">
          <div className="flex gap-1">
            <dt>Balls</dt>
            <dd className="tabular-nums font-semibold text-pitch-50">{facts.balls}</dd>
          </div>
          <div className="flex gap-1">
            <dt>Runs</dt>
            <dd className="tabular-nums font-semibold text-pitch-50">{facts.runs}</dd>
          </div>
          <div className="flex gap-1">
            <dt>Wickets</dt>
            <dd className="tabular-nums font-semibold text-pitch-50">{facts.wickets}</dd>
          </div>
          <div className="flex gap-1">
            <dt>Boundaries</dt>
            <dd className="tabular-nums font-semibold text-pitch-50">
              {facts.fours + facts.sixes}
            </dd>
          </div>
        </dl>
      )}

      <button type="button" className="btn-primary mt-3" onClick={onJumpToLatest}>
        Jump to latest
      </button>
    </section>
  );
}
