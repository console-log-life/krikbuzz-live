'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { AdminControls } from '@/components/AdminControls';
import type { MetricsSnapshot } from '@/lib/types';

const DEMO_MATCH_ID = process.env.NEXT_PUBLIC_DEMO_MATCH_ID ?? 'demo';
const REFRESH_MS = 5_000;

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border border-white/10 bg-ink-800/60 px-3 py-2">
      <dt className="text-[11px] uppercase tracking-wide text-white/50">{label}</dt>
      <dd className="mt-0.5 text-lg font-semibold tabular-nums text-pitch-50">{value}</dd>
      {hint ? <p className="text-[11px] text-white/60">{hint}</p> : null}
    </div>
  );
}

function uptime(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/**
 * The operational view, for an admin.
 *
 * Everything here comes from `GET /api/metrics`, refreshed every five seconds.
 * The endpoint is admin-only on the server; this page only decides what to
 * render, so a fan who guesses the URL sees the same 403 the API returns.
 */
export default function AdminPage() {
  const { token, user, loading: authLoading } = useAuth();
  const [snapshot, setSnapshot] = useState<MetricsSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [resetting, setResetting] = useState(false);
  const abort = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    if (!token) return;
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    try {
      const data = await api.metrics(token, controller.signal);
      setSnapshot(data);
      setUpdatedAt(Date.now());
      setError(null);
    } catch (err) {
      if (controller.signal.aborted) return;
      setError((err as ApiError).message);
    }
  }, [token]);

  useEffect(() => {
    if (authLoading || !token) return undefined;
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => {
      clearInterval(timer);
      abort.current?.abort();
    };
  }, [authLoading, token, load]);

  if (authLoading) {
    return (
      <main className="mx-auto w-full max-w-5xl px-3 py-6 sm:px-5">
        <div className="skeleton h-40 w-full" aria-hidden="true" />
        <p className="sr-only-live">Loading the admin view.</p>
      </main>
    );
  }

  if (!user || user.role !== 'admin') {
    return (
      <main className="mx-auto w-full max-w-5xl px-3 py-6 sm:px-5">
        <section className="card">
          <h1 className="text-lg font-semibold">Admin only</h1>
          <p className="mt-2 text-sm text-pitch-100">
            This page shows what the server is doing. Sign in with the admin account to see it.
          </p>
          <Link href="/login" className="btn-primary mt-4">
            Sign in
          </Link>
        </section>
      </main>
    );
  }

  const llmRows = snapshot ? Object.entries(snapshot.llm) : [];
  const rateRows = snapshot ? Object.entries(snapshot.rateLimits) : [];
  const matchRows = snapshot ? Object.entries(snapshot.sockets.byMatch) : [];

  const resetCounters = async (): Promise<void> => {
    if (!token) return;
    setResetting(true);
    try {
      await api.resetMetrics(token);
      await load();
    } catch (err) {
      setError((err as ApiError).message);
    } finally {
      setResetting(false);
    }
  };

  return (
    <main className="mx-auto w-full max-w-5xl space-y-4 px-3 py-6 sm:px-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Operations</h1>
          <p className="text-sm text-white/60">
            {snapshot
              ? `instance ${snapshot.instanceId} · up ${uptime(snapshot.uptimeSeconds)}`
              : 'reading the counters…'}
            {updatedAt ? ` · refreshed ${new Date(updatedAt).toLocaleTimeString()}` : ''}
          </p>
        </div>
        <div className="flex gap-2">
          <button type="button" className="btn-ghost" onClick={() => void load()}>
            Refresh now
          </button>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => void resetCounters()}
            disabled={resetting}
          >
            {resetting ? 'Resetting…' : 'Reset counters'}
          </button>
        </div>
      </header>

      {error ? (
        <div className="card border-red-500/40 bg-red-500/10" role="alert">
          <p className="text-sm text-red-100">{error}</p>
          <button type="button" className="btn-ghost mt-3" onClick={() => void load()}>
            Try again
          </button>
        </div>
      ) : null}

      {!snapshot && !error ? <div className="skeleton h-28 w-full" aria-hidden="true" /> : null}

      {snapshot ? (
        <>
          <section className="card" aria-label="Live connections and the ball fan-out">
            <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-white/60">
              Feed
            </h2>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Stat label="Sockets" value={String(snapshot.sockets.total)} />
              <Stat label="Balls out" value={String(snapshot.balls.broadcast)} />
              <Stat
                label="Fan-out p95"
                value={`${snapshot.balls.fanoutMs.p95} ms`}
                hint={`mean ${snapshot.balls.fanoutMs.mean} ms · max ${snapshot.balls.fanoutMs.max} ms`}
              />
              <Stat
                label="Deliveries"
                value={String(snapshot.balls.deliveries)}
                hint={`${snapshot.balls.sendFailures} send failures`}
              />
            </dl>
            {matchRows.length > 0 ? (
              <table className="mt-3 w-full text-left text-sm">
                <caption className="sr-only">Connected sockets by match and mode</caption>
                <thead className="text-[11px] uppercase tracking-wide text-white/50">
                  <tr>
                    <th scope="col" className="py-1">Match</th>
                    <th scope="col" className="py-1 text-right">Total</th>
                    <th scope="col" className="py-1 text-right">Full</th>
                    <th scope="col" className="py-1 text-right">Data Saver</th>
                    <th scope="col" className="py-1 text-right">Catching up</th>
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {matchRows.map(([matchId, counts]) => (
                    <tr key={matchId} className="border-t border-white/10">
                      <th scope="row" className="py-1 font-medium">{matchId}</th>
                      <td className="py-1 text-right">{counts.total}</td>
                      <td className="py-1 text-right">{counts.full}</td>
                      <td className="py-1 text-right">{counts.lite}</td>
                      <td className="py-1 text-right">{counts.catchingUp}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="mt-3 text-sm text-white/50">No sockets connected right now.</p>
            )}
            {snapshot.balls.slowSocketsClosed > 0 ? (
              <p className="mt-2 text-xs text-amber-200">
                {snapshot.balls.slowSocketsClosed} slow socket
                {snapshot.balls.slowSocketsClosed === 1 ? '' : 's'} dropped for not reading
                ({snapshot.balls.backpressureSkips} writes skipped). They replay on reconnect.
              </p>
            ) : null}
          </section>

          <section className="card" aria-label="Reconnects and replay">
            <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-white/60">
              Replay
            </h2>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Stat label="Connects" value={String(snapshot.replay.connects)} />
              <Stat label="Balls replayed" value={String(snapshot.replay.balls.count)} />
              <Stat label="Mean a connect" value={String(snapshot.replay.balls.mean)} />
              <Stat label="Largest" value={String(snapshot.replay.balls.max)} />
            </dl>
          </section>

          <section className="card" aria-label="Model calls by feature">
            <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-white/60">
              AI calls
            </h2>
            {llmRows.length === 0 ? (
              <p className="text-sm text-white/50">
                No model calls counted yet. With no API key every feature runs on templates, which
                is counted as a fallback.
              </p>
            ) : (
              <table className="w-full text-left text-sm">
                <caption className="sr-only">Model calls by feature</caption>
                <thead className="text-[11px] uppercase tracking-wide text-white/50">
                  <tr>
                    <th scope="col" className="py-1">Feature</th>
                    <th scope="col" className="py-1 text-right">Calls</th>
                    <th scope="col" className="py-1 text-right">Model</th>
                    <th scope="col" className="py-1 text-right">Fallback</th>
                    <th scope="col" className="py-1 text-right">Timeout</th>
                    <th scope="col" className="py-1 text-right">p95</th>
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {llmRows.map(([feature, counts]) => (
                    <tr key={feature} className="border-t border-white/10">
                      <th scope="row" className="py-1 font-medium">{feature}</th>
                      <td className="py-1 text-right">{counts.calls}</td>
                      <td className="py-1 text-right">{counts.llm}</td>
                      <td className="py-1 text-right">{counts.fallback}</td>
                      <td className="py-1 text-right">{counts.timeout}</td>
                      <td className="py-1 text-right">{counts.latency.p95} ms</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <section className="card" aria-label="Moderation, limits and alerts">
            <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-white/60">
              Guardrails
            </h2>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Stat
                label="Chat checked"
                value={String(snapshot.moderation.checked)}
                hint={`${snapshot.moderation.blocked} blocked`}
              />
              <Stat
                label="Rate-limited"
                value={String(rateRows.reduce((sum, [, count]) => sum + count, 0))}
                hint={rateRows.map(([name, count]) => `${name} ${count}`).join(' · ') || 'none'}
              />
              <Stat
                label="Wicket pushes"
                value={String(snapshot.push.sent)}
                hint={`${snapshot.push.failed} failed · ${snapshot.push.removed} expired`}
              />
              <Stat label="Instance" value={snapshot.instanceId} />
            </dl>
          </section>

          <section className="card" aria-label="Process health">
            <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-white/60">
              Process
            </h2>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Stat label="Memory (RSS)" value={`${snapshot.process.rssMb} MB`} hint={`heap ${snapshot.process.heapUsedMb} MB`} />
              <Stat label="CPU" value={`${snapshot.process.cpuPercent}%`} hint="of one core, since the last read" />
              <Stat
                label="Loop lag p95"
                value={`${snapshot.process.eventLoopLagMs.p95} ms`}
                hint={`max ${snapshot.process.eventLoopLagMs.max} ms · timer floor ${snapshot.process.eventLoopLagMs.resolutionMs} ms`}
              />
              <Stat label="Up" value={uptime(snapshot.uptimeSeconds)} />
            </dl>
          </section>
        </>
      ) : null}

      <AdminControls matchId={DEMO_MATCH_ID} />

      <p className="text-xs text-white/60">
        Refreshes every {REFRESH_MS / 1000} seconds.{' '}
        <Link href={`/match/${DEMO_MATCH_ID}`} className="underline underline-offset-4">
          Back to the match
        </Link>
      </p>
    </main>
  );
}
