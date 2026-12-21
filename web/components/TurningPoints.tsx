'use client';

import type { TurningPoint } from '@/lib/types';

interface Props {
  points: TurningPoint[];
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
}

export function TurningPoints({ points, loading, error, onRefresh }: Props) {
  return (
    <section className="card" aria-label="Turning points">
      <div className="mb-3 flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-white/60">
          Turning points
        </h2>
        <button type="button" className="text-xs text-pitch-100 underline" onClick={onRefresh}>
          Refresh
        </button>
      </div>

      {error ? (
        <p className="text-sm text-red-400" role="alert">
          {error}
        </p>
      ) : loading ? (
        <ul className="space-y-2" aria-busy="true">
          {[0, 1, 2].map((key) => (
            <li key={key} className="skeleton h-10 w-full" />
          ))}
        </ul>
      ) : points.length === 0 ? (
        <p className="text-sm text-white/50">
          Nothing has swung the match yet. Check back after a few overs.
        </p>
      ) : (
        <ol className="space-y-2">
          {points.map((point) => (
            <li key={point.seq} className="flex items-start gap-3">
              <span
                className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-xs font-bold tabular-nums ${
                  point.swing > 0 ? 'bg-pitch-500 text-white' : 'bg-red-600 text-white'
                }`}
                aria-hidden="true"
              >
                {point.swing > 0 ? '+' : ''}
                {point.swing}
              </span>
              <p className="min-w-0 text-sm">
                <a href={`#ball-${point.seq}`} className="underline decoration-white/30">
                  {point.description}
                </a>{' '}
                <span className="text-white/50">
                  {point.battingTeam} went from {point.before}% to {point.after}%.
                </span>
              </p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
