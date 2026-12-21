'use client';

import { useState } from 'react';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import type { LeaderboardRow, League } from '@/lib/types';

interface Props {
  league: League;
  matchId: string;
  /** Standings pushed over the socket, when the match page has them. */
  board: LeaderboardRow[] | null;
  onChanged: () => void;
}

/**
 * One league: its code to share, its standings, and the controls its owner has.
 *
 * The standings are the same points as the main leaderboard, filtered to this
 * league's members, so a fan's total never disagrees between the two.
 */
export function LeagueCard({ league, matchId, board, onChanged }: Props) {
  const { token, user } = useAuth();
  const [rows, setRows] = useState<LeaderboardRow[] | null>(board);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(league.name);

  const shown = board ?? rows;

  const loadBoard = async (): Promise<void> => {
    if (!token) return;
    setLoading(true);
    setError(null);
    try {
      const result = await api.leagueLeaderboard(token, league.id, matchId);
      setRows(result.leaderboard);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const toggle = (): void => {
    const next = !open;
    setOpen(next);
    if (next && !shown) void loadBoard();
  };

  const copyCode = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(league.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2_000);
    } catch {
      setError('Could not copy. The code is shown above; type it out instead.');
    }
  };

  const leave = async (): Promise<void> => {
    if (!token) return;
    setError(null);
    try {
      await api.leaveLeague(token, league.id);
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const rename = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (!token) return;
    setError(null);
    try {
      await api.renameLeague(token, league.id, name.trim());
      setRenaming(false);
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <li className="card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          {renaming ? (
            <form onSubmit={(event) => void rename(event)} className="flex flex-wrap gap-2">
              <label className="sr-only-live" htmlFor={`name-${league.id}`}>
                League name
              </label>
              <input
                id={`name-${league.id}`}
                value={name}
                maxLength={40}
                onChange={(event) => setName(event.target.value)}
                className="input w-48"
              />
              <button type="submit" className="btn-primary">
                Save
              </button>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => {
                  setName(league.name);
                  setRenaming(false);
                }}
              >
                Cancel
              </button>
            </form>
          ) : (
            <h3 className="truncate font-semibold">{league.name}</h3>
          )}
          <p className="text-xs text-white/50">
            {league.memberCount} {league.memberCount === 1 ? 'member' : 'members'} · run by{' '}
            {league.isOwner ? 'you' : league.ownerName}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <code
            className="rounded bg-white/10 px-2 py-1 text-sm font-semibold tracking-[0.2em]"
            aria-label={`Join code ${[...league.code].join(' ')}`}
          >
            {league.code}
          </code>
          <button type="button" className="btn-ghost" onClick={() => void copyCode()}>
            {copied ? 'Copied' : 'Copy code'}
          </button>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          className="btn-ghost"
          onClick={toggle}
          aria-expanded={open}
          aria-controls={`board-${league.id}`}
        >
          {open ? 'Hide standings' : 'Show standings'}
        </button>
        {league.isOwner && !renaming && (
          <button type="button" className="btn-ghost" onClick={() => setRenaming(true)}>
            Rename
          </button>
        )}
        <button type="button" className="btn-ghost" onClick={() => void leave()}>
          Leave
        </button>
      </div>

      <div id={`board-${league.id}`} hidden={!open} className="mt-3">
        {loading ? (
          <div className="space-y-2" aria-busy="true">
            {[0, 1, 2].map((key) => (
              <div key={key} className="skeleton h-6 w-full" />
            ))}
          </div>
        ) : error ? (
          <div role="alert" className="text-sm text-red-400">
            <p>{error}</p>
            <button type="button" className="btn-ghost mt-2" onClick={() => void loadBoard()}>
              Try again
            </button>
          </div>
        ) : !shown || shown.length === 0 ? (
          <p className="text-sm text-white/50">
            No points in this league yet. Call an over on the match page and it will show up here.
          </p>
        ) : (
          <table className="w-full text-sm">
            <caption className="sr-only-live">{league.name} standings</caption>
            <thead>
              <tr className="text-left text-xs uppercase text-white/50">
                <th scope="col" className="py-1">
                  #
                </th>
                <th scope="col" className="py-1">
                  Fan
                </th>
                <th scope="col" className="py-1 text-right">
                  Calls
                </th>
                <th scope="col" className="py-1 text-right">
                  Points
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((row) => {
                const mine = row.userId === user?.id;
                return (
                  <tr
                    key={row.userId}
                    className={`border-t border-white/5 ${mine ? 'bg-pitch-500/15' : ''}`}
                  >
                    <td className="py-1 tabular-nums text-white/50">{row.rank}</td>
                    <td className="py-1">
                      {row.userName}
                      {mine && <span className="ml-1 text-xs text-pitch-200">(you)</span>}
                    </td>
                    <td className="py-1 text-right tabular-nums text-white/60">
                      {row.predictions}
                    </td>
                    <td className="py-1 text-right font-semibold tabular-nums">{row.points}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </li>
  );
}
