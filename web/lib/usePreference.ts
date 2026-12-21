'use client';

import { useCallback, useEffect, useState } from 'react';
import { useAuth } from './auth';

/**
 * A small preference kept per fan.
 *
 * The value is stored under the signed-in user's id, so two people sharing a
 * browser keep their own choice, and a signed-out visitor gets a guest slot.
 * Rendering starts from the fallback and the stored value is read after mount,
 * which keeps the server and client markup identical.
 */
export function usePreference<T extends string>(
  key: string,
  fallback: T,
  allowed: readonly T[],
): [T, (value: T) => void, boolean] {
  const { user } = useAuth();
  const scope = user?.id ?? 'guest';
  const storageKey = `krikbuzz.${key}.${scope}`;

  const [value, setValue] = useState<T>(fallback);
  const [restored, setRestored] = useState(false);

  useEffect(() => {
    setRestored(false);
    if (typeof window === 'undefined') return;
    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem(storageKey);
    } catch {
      // Private browsing can refuse storage; the default is fine.
    }
    setValue(stored && (allowed as readonly string[]).includes(stored) ? (stored as T) : fallback);
    setRestored(true);
    // `allowed` is a module-level constant in every caller.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey, fallback]);

  const update = useCallback(
    (next: T) => {
      setValue(next);
      try {
        window.localStorage.setItem(storageKey, next);
      } catch {
        // Not being able to remember it is not worth an error.
      }
    },
    [storageKey],
  );

  return [value, update, restored];
}
