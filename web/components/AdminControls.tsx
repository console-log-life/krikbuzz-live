'use client';

import { useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { useAuth } from '@/lib/auth';

/**
 * Simulator controls. The buttons are only rendered for an admin, but the real
 * check is on the server: a fan calling this endpoint gets a 403.
 */
export function AdminControls({ matchId }: { matchId: string }) {
  const { token, user } = useAuth();
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!user || user.role !== 'admin' || !token) return null;

  const run = async (action: string, intervalMs?: number) => {
    setBusy(action);
    setError(null);
    setNotice(null);
    try {
      const { simulator } = await api.simulate(matchId, token, { action, intervalMs });
      setNotice(
        `${action} · ${simulator.running ? 'running' : 'paused'} at ${simulator.intervalMs} ms a ball`,
      );
    } catch (err) {
      setError((err as ApiError).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="card" aria-label="Simulator controls">
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-white/60">
        Simulator (admin)
      </h2>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-ghost" disabled={busy !== null} onClick={() => void run('start')}>
          Start
        </button>
        <button type="button" className="btn-ghost" disabled={busy !== null} onClick={() => void run('pause')}>
          Pause
        </button>
        <button type="button" className="btn-ghost" disabled={busy !== null} onClick={() => void run('reset')}>
          New match
        </button>
        <button
          type="button"
          className="btn-ghost"
          disabled={busy !== null}
          onClick={() => void run('speed', 1200)}
        >
          Fast (1.2s)
        </button>
        <button
          type="button"
          className="btn-ghost"
          disabled={busy !== null}
          onClick={() => void run('speed', 2500)}
        >
          Normal (2.5s)
        </button>
      </div>
      {notice && (
        <p className="mt-2 text-sm text-pitch-300" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="mt-2 text-sm text-red-400" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
