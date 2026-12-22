'use client';

import Link from 'next/link';
import { useAuth } from '@/lib/auth';

export function SiteHeader() {
  const { user, loading, signOut } = useAuth();

  return (
    <header className="sticky top-0 z-40 border-b border-white/10 bg-ink-900/90 backdrop-blur">
      <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-3 px-3 py-3 sm:px-5">
        <Link href="/" className="text-lg font-bold tracking-tight">
          Krikbuzz <span className="text-pitch-500">Live</span>
        </Link>

        <nav aria-label="Main" className="flex items-center gap-3 text-sm">
          <Link href="/leagues" className="text-pitch-100 underline-offset-4 hover:underline">
            Leagues
          </Link>
          {loading ? (
            <span className="skeleton h-8 w-24" aria-hidden="true" />
          ) : user ? (
            <>
              {user.role === 'admin' ? (
                <Link href="/admin" className="text-pitch-100 underline-offset-4 hover:underline">
                  Ops
                </Link>
              ) : null}
              <span className="hidden text-pitch-100 sm:inline">
                {user.name}
                {user.role === 'admin' ? ' · admin' : ''}
              </span>
              <button type="button" className="btn-ghost" onClick={signOut}>
                Sign out
              </button>
            </>
          ) : (
            <Link href="/login" className="btn-primary">
              Sign in
            </Link>
          )}
        </nav>
      </div>
    </header>
  );
}
