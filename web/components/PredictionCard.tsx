'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ApiError, api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { BUCKETS, type Ball, type Bucket, type Prediction } from '@/lib/types';

interface Props {
  matchId: string;
  balls: Ball[];
  innings: number;
  ballIntervalMs?: number;
}

/**
 * Lets a fan call the next over. Any ball stored in an over closes it, so the
 * card always offers the over after the one in progress.
 */
export function PredictionCard({ matchId, balls, innings, ballIntervalMs = 2500 }: Props) {
  const { token, user } = useAuth();
  const [predictions, setPredictions] = useState<Prediction[]>([]);
  const [pending, setPending] = useState<Bucket | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);

  const lastBall = balls[balls.length - 1];
  const nextOver = lastBall ? lastBall.over + 1 : 0;
  const ballsLeftInOver = lastBall ? Math.max(0, 6 - lastBall.ballInOver) : 6;

  const existing = useMemo(
    () => predictions.find((p) => p.innings === innings && p.over === nextOver) ?? null,
    [predictions, innings, nextOver],
  );

  useEffect(() => {
    if (!token) {
      setPredictions([]);
      return;
    }
    let cancelled = false;
    api
      .myPredictions(matchId, token)
      .then(({ predictions: mine }) => {
        if (!cancelled) setPredictions(mine);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [matchId, token, nextOver]);

  // A rough countdown to the next over, from the balls still to be bowled.
  useEffect(() => {
    setSecondsLeft(Math.round((ballsLeftInOver * ballIntervalMs) / 1000));
    const timer = setInterval(() => {
      setSecondsLeft((value) => (value === null ? null : Math.max(0, value - 1)));
    }, 1000);
    return () => clearInterval(timer);
  }, [ballsLeftInOver, ballIntervalMs, lastBall?.seq]);

  const submit = async (bucket: Bucket) => {
    if (!token) return;
    setPending(bucket);
    setError(null);
    setNotice(null);
    try {
      const { prediction } = await api.predict(matchId, token, {
        innings,
        over: nextOver,
        bucket,
      });
      setPredictions((previous) => [...previous, prediction]);
      setNotice(`Locked in ${bucket} for over ${nextOver + 1}.`);
    } catch (err) {
      const apiError = err as ApiError;
      setError(
        apiError.code === 'over_locked'
          ? 'That over has already started. Try the next one.'
          : apiError.code === 'prediction_exists'
            ? 'You have already called this over.'
            : apiError.message,
      );
    } finally {
      setPending(null);
    }
  };

  if (!user || !token) {
    return (
      <section className="card" aria-label="Predict the next over">
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-white/60">
          Predict the next over
        </h2>
        <p className="text-sm text-white/70">
          <Link href="/login" className="font-semibold text-pitch-500 underline">
            Sign in
          </Link>{' '}
          to call how many runs the next over will bring.
        </p>
      </section>
    );
  }

  return (
    <section className="card" aria-label="Predict the next over">
      <div className="mb-3 flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-white/60">
          Predict over {nextOver + 1}
        </h2>
        <p className="text-xs text-white/50" aria-live="polite">
          {ballsLeftInOver === 0
            ? 'starting now'
            : `closes in ${ballsLeftInOver} ball${ballsLeftInOver === 1 ? '' : 's'}${
                secondsLeft !== null ? ` · about ${secondsLeft}s` : ''
              }`}
        </p>
      </div>

      <fieldset disabled={Boolean(existing) || pending !== null}>
        <legend className="sr-only-live">Runs in over {nextOver + 1}</legend>
        <div className="grid grid-cols-3 gap-2">
          {BUCKETS.map((bucket) => {
            const chosen = existing?.bucket === bucket;
            return (
              <button
                key={bucket}
                type="button"
                onClick={() => void submit(bucket)}
                aria-pressed={chosen}
                className={`btn ${
                  chosen
                    ? 'bg-pitch-500 text-white'
                    : 'border border-white/15 text-pitch-100 hover:bg-white/10'
                }`}
              >
                {pending === bucket ? 'Saving…' : bucket}
              </button>
            );
          })}
        </div>
      </fieldset>

      {existing && (
        <p className="mt-3 text-sm text-pitch-100">
          Your call: <strong>{existing.bucket}</strong>
          {existing.scored
            ? ` · over went for ${existing.actualRuns} (${existing.actualBucket}) · ${existing.points} points`
            : ' · waiting on the over'}
        </p>
      )}

      {notice && (
        <p className="mt-2 text-sm text-pitch-500" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="mt-2 text-sm text-red-400" role="alert">
          {error}
        </p>
      )}

      {predictions.filter((p) => p.scored).length > 0 && (
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer text-white/60">Your settled calls</summary>
          <ul className="mt-2 space-y-1">
            {predictions
              .filter((p) => p.scored)
              .slice(-6)
              .reverse()
              .map((p) => (
                <li key={p.id} className="flex justify-between gap-2 text-white/70">
                  <span>
                    Over {p.over + 1} · called {p.bucket}
                  </span>
                  <span className="tabular-nums">
                    {p.actualRuns} runs · {p.points} pts
                  </span>
                </li>
              ))}
          </ul>
        </details>
      )}
    </section>
  );
}
