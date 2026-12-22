'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/lib/auth';
import { api, ApiError } from '@/lib/api';
import {
  REACTIONS,
  REACTION_LABELS,
  type Ball,
  type PulseView,
  type Reaction,
} from '@/lib/types';

interface Props {
  matchId: string;
  pulse: PulseView | null;
  latestBall: Ball | undefined;
  loading: boolean;
  /** Applied straight away so the tap feels instant, then confirmed. */
  onLocalPulse: (pulse: PulseView) => void;
}

/** A quiet crowd still shows a sliver, so the meter never looks broken. */
function meterWidth(intensity: number): string {
  return `${Math.max(2, Math.min(100, intensity))}%`;
}

function noiseLabel(intensity: number): string {
  if (intensity >= 80) return 'Deafening';
  if (intensity >= 55) return 'Loud';
  if (intensity >= 30) return 'Building';
  if (intensity > 0) return 'Murmuring';
  return 'Quiet';
}

/**
 * Crowd Pulse: one tap a ball, and the stadium noise meter.
 *
 * The meter is driven by the aggregated `pulse` message, which arrives at most
 * once a second however many fans are tapping. The bar animates with a CSS
 * transition that is dropped under `prefers-reduced-motion`.
 */
export function CrowdPulse({ matchId, pulse, latestBall, loading, onLocalPulse }: Props) {
  const { token } = useAuth();
  const [yours, setYours] = useState<Reaction | null>(null);
  const [pending, setPending] = useState<Reaction | null>(null);
  const [error, setError] = useState<string | null>(null);

  const seq = latestBall?.seq ?? 0;
  const counts = pulse?.counts ?? {};
  const intensity = pulse?.intensity ?? 0;

  const react = async (emoji: Reaction): Promise<void> => {
    if (!token || seq <= 0) return;
    setPending(emoji);
    setError(null);
    try {
      const result = await api.react(matchId, token, seq, emoji);
      setYours(result.yours);
      onLocalPulse(result.pulse);
    } catch (err) {
      const message =
        err instanceof ApiError && err.code === 'reaction_window_closed'
          ? 'That ball has moved on. React to the latest one.'
          : err instanceof ApiError && err.code === 'rate_limited'
            ? 'Easy there. A few taps a second is plenty.'
            : (err as Error).message;
      setError(message);
    } finally {
      setPending(null);
    }
  };

  return (
    <section className="card" aria-label="Crowd pulse">
      <div className="mb-3 flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-white/60">
          Crowd pulse
        </h2>
        <span className="text-xs text-white/60 tabular-nums">
          {pulse ? `${pulse.total} on this ball` : ''}
        </span>
      </div>

      {/* The noise meter. */}
      <div
        role="meter"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={intensity}
        aria-valuetext={`Crowd noise ${noiseLabel(intensity)}, ${intensity} out of 100`}
        aria-label="Stadium noise"
        className="h-3 w-full overflow-hidden rounded-full bg-white/10"
      >
        <div
          className="h-full rounded-full bg-gradient-to-r from-pitch-600 to-amber-400 transition-[width] duration-700 ease-out motion-reduce:transition-none"
          style={{ width: meterWidth(intensity) }}
        />
      </div>
      <p className="mt-1 text-xs text-white/60" role="status">
        {loading ? 'Reading the crowd\u2026' : `${noiseLabel(intensity)} \u00b7 ${intensity}/100`}
      </p>

      {/* The reaction bar. */}
      <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="React to the latest ball">
        {REACTIONS.map((emoji) => {
          const count = counts[emoji] ?? 0;
          const mine = yours === emoji;
          return (
            <button
              key={emoji}
              type="button"
              onClick={() => void react(emoji)}
              disabled={!token || seq <= 0 || pending !== null}
              aria-pressed={mine}
              aria-label={`React with ${REACTION_LABELS[emoji]}${count > 0 ? `, ${count} so far` : ''}`}
              className={`flex items-center gap-1 rounded-full px-3 py-1 text-sm transition-colors disabled:opacity-40 ${
                mine ? 'bg-pitch-500 text-black' : 'border border-white/15 hover:border-white/40'
              }`}
            >
              <span aria-hidden="true">{emoji}</span>
              <span className="text-xs tabular-nums">{count}</span>
            </button>
          );
        })}
      </div>

      {!token ? (
        <p className="mt-2 text-xs text-white/50">
          <Link href="/login" className="underline">
            Sign in
          </Link>{' '}
          to react to the action.
        </p>
      ) : seq <= 0 ? (
        <p className="mt-2 text-xs text-white/50">Reactions open with the first ball.</p>
      ) : pulse && pulse.total === 0 ? (
        <p className="mt-2 text-xs text-white/50">Be the first to react to this ball.</p>
      ) : null}

      {error && (
        <p className="mt-2 text-xs text-red-400" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
