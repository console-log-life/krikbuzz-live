'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { LeagueCard } from '@/components/LeagueCard';
import type { League, LeagueBoard } from '@/lib/types';

interface Props {
  matchId: string;
  /** Standings pushed over the socket after each over, by league id. */
  boards: Record<string, LeagueBoard>;
}

/**
 * The fan's private leagues, live on the match page.
 *
 * The list comes from the API once; the standings then update themselves from
 * the `league_leaderboard` message the server sends to members after each over.
 */
export function MatchLeagues({ matchId, boards }: Props) {
  const { token, loading: authLoading } = useAuth();
  const [leagues, setLeagues] = useState<League[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!token) {
      setLeagues([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const result = await api.leagues(token);
      setLeagues(result.leagues);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    if (authLoading) return;
    void load();
  }, [authLoading, load]);

  if (!authLoading && !token) return null;

  return (
    <section className="card" aria-label="My leagues">
      <div className="mb-3 flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-white/60">My leagues</h2>
        <Link href="/leagues" className="text-xs text-pitch-100 underline">
          Manage
        </Link>
      </div>

      {loading ? (
        <div className="space-y-2" aria-busy="true">
          {[0, 1].map((key) => (
            <div key={key} className="skeleton h-6 w-full" />
          ))}
        </div>
      ) : error ? (
        <div role="alert">
          <p className="text-sm text-red-400">{error}</p>
          <button type="button" className="btn-ghost mt-2" onClick={() => void load()}>
            Try again
          </button>
        </div>
      ) : leagues.length === 0 ? (
        <p className="text-sm text-white/50">
          No leagues yet.{' '}
          <Link href="/leagues" className="underline">
            Start one
          </Link>{' '}
          and play your friends.
        </p>
      ) : (
        <ul className="space-y-3">
          {leagues.map((league) => (
            <LeagueCard
              key={league.id}
              league={league}
              matchId={matchId}
              board={boards[league.id]?.entries ?? null}
              onChanged={() => void load()}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
