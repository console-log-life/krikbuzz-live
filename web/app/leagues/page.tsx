'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { LeagueCard } from '@/components/LeagueCard';
import type { League } from '@/lib/types';

const DEMO_MATCH_ID = process.env.NEXT_PUBLIC_DEMO_MATCH_ID ?? 'demo';

/**
 * Private prediction leagues.
 *
 * Create one, share the six-character code, and the standings come from the
 * same scored predictions as the main game, filtered to the people in it.
 */
export default function LeaguesPage() {
  const { token, loading: authLoading } = useAuth();
  const [leagues, setLeagues] = useState<League[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!token) {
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

  const submitCreate = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (!token || name.trim().length === 0) return;
    setBusy(true);
    setFormError(null);
    setNotice(null);
    try {
      const result = await api.createLeague(token, name.trim());
      setName('');
      setNotice(`${result.league.name} created. Share the code ${result.league.code}.`);
      await load();
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const submitJoin = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (!token || code.trim().length === 0) return;
    setBusy(true);
    setFormError(null);
    setNotice(null);
    try {
      const result = await api.joinLeague(token, code.trim());
      setCode('');
      setNotice(`You are in ${result.league.name}.`);
      await load();
    } catch (err) {
      const message =
        err instanceof ApiError && err.status === 404
          ? 'No league has that code. Check it with whoever sent it.'
          : (err as Error).message;
      setFormError(message);
    } finally {
      setBusy(false);
    }
  };

  if (!authLoading && !token) {
    return (
      <section className="card">
        <h1 className="mb-1 text-lg font-semibold">Leagues</h1>
        <p className="text-sm text-white/60">
          <Link href="/login" className="underline">
            Sign in
          </Link>{' '}
          to create a private league or join one with a code.
        </p>
      </section>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-lg font-semibold">Leagues</h1>
        <Link href={`/match/${DEMO_MATCH_ID}`} className="text-sm text-pitch-100 underline">
          Back to the match
        </Link>
      </div>

      <section className="card" aria-label="Start or join a league">
        <div className="grid gap-4 sm:grid-cols-2">
          <form onSubmit={(event) => void submitCreate(event)} className="space-y-2">
            <label htmlFor="league-name" className="block text-sm font-medium">
              Create a league
            </label>
            <input
              id="league-name"
              className="input w-full"
              placeholder="Hostel Block C"
              value={name}
              maxLength={40}
              onChange={(event) => setName(event.target.value)}
              aria-describedby="league-name-help"
            />
            <p id="league-name-help" className="text-xs text-white/60">
              Up to 40 characters. You get a code to share.
            </p>
            <button type="submit" className="btn-primary" disabled={busy || name.trim() === ''}>
              Create
            </button>
          </form>

          <form onSubmit={(event) => void submitJoin(event)} className="space-y-2">
            <label htmlFor="league-code" className="block text-sm font-medium">
              Join with a code
            </label>
            <input
              id="league-code"
              className="input w-full uppercase tracking-[0.2em]"
              placeholder="ABCD23"
              value={code}
              maxLength={8}
              autoCapitalize="characters"
              autoComplete="off"
              onChange={(event) => setCode(event.target.value)}
              aria-describedby="league-code-help"
            />
            <p id="league-code-help" className="text-xs text-white/60">
              Six characters. Case does not matter.
            </p>
            <button type="submit" className="btn-primary" disabled={busy || code.trim() === ''}>
              Join
            </button>
          </form>
        </div>

        {notice && (
          <p className="mt-3 text-sm text-pitch-200" role="status">
            {notice}
          </p>
        )}
        {formError && (
          <p className="mt-3 text-sm text-red-400" role="alert">
            {formError}
          </p>
        )}
      </section>

      {loading ? (
        <ul className="space-y-3" aria-busy="true">
          {[0, 1].map((key) => (
            <li key={key} className="skeleton h-28 w-full" />
          ))}
        </ul>
      ) : error ? (
        <div className="card" role="alert">
          <p className="text-sm text-red-400">{error}</p>
          <button type="button" className="btn-primary mt-3" onClick={() => void load()}>
            Try again
          </button>
        </div>
      ) : leagues.length === 0 ? (
        <p className="card text-sm text-white/50">
          You are not in a league yet. Create one above and send the code to your friends.
        </p>
      ) : (
        <ul className="space-y-3">
          {leagues.map((league) => (
            <LeagueCard
              key={league.id}
              league={league}
              matchId={DEMO_MATCH_ID}
              board={null}
              onChanged={() => void load()}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
