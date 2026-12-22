'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
import type { MatchSummary } from '@/lib/types';

export default function MatchListPage() {
  const [matches, setMatches] = useState<MatchSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    api
      .matches()
      .then(({ matches: list }) => {
        if (!cancelled) setMatches(list);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  return (
    <div className="space-y-4">
      <header>
        <h1 className="text-2xl font-bold">Matches</h1>
        <p className="text-sm text-white/60">
          Ball-by-ball coverage, over predictions and fan chat.
        </p>
      </header>

      {error && (
        <div className="card" role="alert">
          <p className="text-sm text-red-400">{error}</p>
          <button
            type="button"
            className="btn-ghost mt-2"
            onClick={() => setReloadKey((key) => key + 1)}
          >
            Try again
          </button>
        </div>
      )}

      {!matches && !error && (
        <ul className="space-y-3" aria-busy="true" aria-label="Loading matches">
          {[0, 1].map((key) => (
            <li key={key} className="card">
              <div className="skeleton mb-2 h-5 w-48" />
              <div className="skeleton h-4 w-32" />
            </li>
          ))}
        </ul>
      )}

      {matches && matches.length === 0 && (
        <div className="card">
          <p className="text-sm text-white/60">
            No matches are scheduled. The demo match appears as soon as the server starts.
          </p>
        </div>
      )}

      {matches && matches.length > 0 && (
        <ul className="space-y-3">
          {matches.map((match) => (
            <li key={match.id}>
              <Link
                href={`/match/${match.id}`}
                className="card block transition-colors hover:border-pitch-500/60"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="font-semibold">{match.name}</h2>
                    <p className="text-sm text-white/60">
                      {match.venue} · {match.oversPerInnings} overs
                    </p>
                  </div>
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                      match.status === 'live'
                        ? 'bg-pitch-600 text-white'
                        : 'bg-white/10 text-pitch-100'
                    }`}
                  >
                    {match.status}
                  </span>
                </div>
                <p className="mt-2 text-sm text-pitch-100">
                  Innings {match.currentInnings} · {match.battingTeam} batting
                  {match.target ? ` · target ${match.target}` : ''}
                </p>
                {match.result && <p className="mt-1 text-sm text-white/70">{match.result}</p>}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
