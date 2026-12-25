'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { ApiError, api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { usePreference } from '@/lib/usePreference';
import { useSpeech, useVoiceInput } from '@/lib/useVoice';
import type { Lang } from '@/lib/types';

const SUGGESTIONS = [
  'What is the score?',
  'Who is the top scorer?',
  'Who has taken the most wickets?',
  'How many sixes have been hit?',
];

/**
 * Speech recognition hears Hindi as Hindi; the answers themselves are built in
 * English from the stored balls, so that is what is read back.
 */
const RECOGNITION_LANG: Record<Lang, string> = {
  en: 'en-IN',
  hi: 'hi-IN',
  hinglish: 'en-IN',
};

export function AskBox({ matchId, lang = 'en' }: { matchId: string; lang?: Lang }) {
  const { token, user } = useAuth();
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Answers are only read out when the question was asked out loud, and the fan
  // can turn even that off. A typed question is never answered aloud.
  const [readAloud, setReadAloud] = usePreference<'on' | 'off'>('askAloud', 'on', ['on', 'off']);
  const askedByVoice = useRef(false);
  const speaker = useSpeech('en-IN');
  const voice = useVoiceInput({
    lang: RECOGNITION_LANG[lang],
    onResult: (transcript) => {
      // Heard it: show what was said and ask, without a button press.
      setQuestion(transcript);
      askedByVoice.current = true;
      void ask(transcript);
    },
  });

  const ask = async (text: string) => {
    if (!token || text.trim().length < 3) return;
    setAsking(true);
    setError(null);
    setAnswer(null);
    speaker.cancel();
    try {
      const result = await api.ask(matchId, token, text.trim());
      setAnswer(result.answer);
      if (askedByVoice.current && readAloud === 'on') speaker.speak(result.answer);
    } catch (err) {
      const apiError = err as ApiError;
      setError(
        apiError.status === 429 ? 'Too many questions at once. Wait a moment.' : apiError.message,
      );
    } finally {
      setAsking(false);
    }
  };

  if (!user || !token) {
    return (
      <section className="card" aria-label="Ask the match">
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-white/60">
          Ask the match
        </h2>
        <p className="text-sm text-white/70">
          <Link href="/login" className="font-semibold text-pitch-300 underline">
            Sign in
          </Link>{' '}
          to ask about this match.
        </p>
      </section>
    );
  }

  return (
    <section className="card" aria-label="Ask the match">
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-white/60">
        Ask the match
      </h2>

      <form
        onSubmit={(event) => {
          event.preventDefault();
          void ask(question);
        }}
      >
        <label className="label" htmlFor="ask-input">
          Your question
        </label>
        <div className="flex gap-2">
          <input
            id="ask-input"
            name="question"
            className="input"
            value={question}
            maxLength={300}
            onChange={(event) => {
            askedByVoice.current = false;
            setQuestion(event.target.value);
          }}
            placeholder="Who is the top scorer?"
            aria-describedby="ask-help"
          />
          {voice.supported && (
            <button
              type="button"
              className="btn-ghost"
              aria-pressed={voice.listening}
              aria-label={voice.listening ? 'Stop listening' : 'Ask by voice'}
              onClick={() => (voice.listening ? voice.stop() : voice.start())}
            >
              {voice.listening ? 'Listening…' : 'Voice'}
            </button>
          )}
          <button type="submit" className="btn-primary" disabled={asking || question.trim().length < 3}>
            {asking ? 'Asking…' : 'Ask'}
          </button>
        </div>
        <p id="ask-help" className="mt-1 text-xs text-white/60">
          Answers come only from this match&apos;s recorded data.
          {voice.supported && ' Ask by voice and the answer is read back.'}
        </p>
      </form>

      {voice.supported && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-white/60" aria-live="polite">
            {voice.listening
              ? voice.interim
                ? `Heard: ${voice.interim}`
                : 'Listening… ask your question.'
              : speaker.speaking
                ? 'Reading the answer out.'
                : ''}
          </p>
          {speaker.supported && (
            <label className="flex items-center gap-2 text-xs text-white/60">
              <input
                type="checkbox"
                checked={readAloud === 'on'}
                onChange={(event) => {
                  const next = event.target.checked ? 'on' : 'off';
                  setReadAloud(next);
                  if (next === 'off') speaker.cancel();
                }}
              />
              Read answers aloud
            </label>
          )}
        </div>
      )}

      {voice.error && (
        <p className="mt-2 text-xs text-amber-300" role="status">
          {voice.error}
        </p>
      )}

      <ul className="mt-3 flex flex-wrap gap-2">
        {SUGGESTIONS.map((suggestion) => (
          <li key={suggestion}>
            <button
              type="button"
              className="rounded-full border border-white/15 px-3 py-1 text-xs text-pitch-100 hover:bg-white/10"
              onClick={() => {
                askedByVoice.current = false;
                setQuestion(suggestion);
                void ask(suggestion);
              }}
            >
              {suggestion}
            </button>
          </li>
        ))}
      </ul>

      <div aria-live="polite" className="mt-3">
        {asking && <p className="text-sm text-white/50">Looking it up…</p>}
        {answer && (
          <div className="rounded-lg bg-white/5 px-3 py-2 text-sm">
            <p>{answer}</p>
            {speaker.supported && (
              <button
                type="button"
                className="mt-2 text-xs font-semibold text-pitch-300 underline"
                onClick={() => (speaker.speaking ? speaker.cancel() : speaker.speak(answer))}
              >
                {speaker.speaking ? 'Stop reading' : 'Read this out'}
              </button>
            )}
          </div>
        )}
        {error && (
          <p className="text-sm text-red-400" role="alert">
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
