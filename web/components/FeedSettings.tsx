'use client';

import { formatKb } from '@/lib/lite';
import { LANGUAGES, LANGUAGE_LABELS, type DataMode, type DataUsage, type Lang } from '@/lib/types';

interface Props {
  lang: Lang;
  onLangChange: (lang: Lang) => void;
  mode: DataMode;
  onModeChange: (mode: DataMode) => void;
  usage: DataUsage | null;
  /** True once the saved choices have been read back. */
  ready: boolean;
  reconnecting: boolean;
}

/**
 * Commentary language and Data Saver.
 *
 * Changing either reconnects the socket with `since=<last seq>`, so nothing is
 * missed; the status line says so while it happens.
 */
export function FeedSettings({
  lang,
  onLangChange,
  mode,
  onModeChange,
  usage,
  ready,
  reconnecting,
}: Props) {
  const lite = mode === 'lite';

  return (
    <section className="card" aria-label="Feed settings">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <fieldset>
          <legend className="mb-2 text-sm font-semibold uppercase tracking-wide text-white/60">
            Commentary language
          </legend>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Commentary language">
            {LANGUAGES.map((option) => (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={lang === option}
                onClick={() => onLangChange(option)}
                className={
                  lang === option
                    ? 'rounded-full bg-pitch-500 px-3 py-1 text-sm font-medium text-black'
                    : 'rounded-full border border-white/15 px-3 py-1 text-sm text-white/70 hover:border-white/40'
                }
              >
                {LANGUAGE_LABELS[option]}
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs text-white/40">
            {ready
              ? 'Saved for next time. Ball-by-ball data never changes.'
              : 'Restoring your choice\u2026'}
          </p>
        </fieldset>

        <div>
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-white/60">
            Data Saver
          </h2>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={lite}
              onChange={(event) => onModeChange(event.target.checked ? 'lite' : 'full')}
              className="h-4 w-4 accent-pitch-500"
            />
            <span>Send a lighter feed</span>
          </label>
          <p className="mt-2 text-xs text-white/40" role="status">
            {!lite
              ? 'Off \u2014 full ball detail and commentary on every delivery.'
              : reconnecting
                ? 'Switching\u2026 missed balls will be replayed.'
                : usage
                  ? `Data saved this match: ${formatKb(usage.full - usage.sent)} (${usage.savedPct}%)`
                  : 'Measuring\u2026 the first figure arrives within 15 seconds.'}
          </p>
        </div>
      </div>
    </section>
  );
}
