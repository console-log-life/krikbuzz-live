'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ApiError, api } from '@/lib/api';
import { useAuth } from '@/lib/auth';

const SUGGESTIONS = [
  'What is the score?',
  'Who is the top scorer?',
  'Who has taken the most wickets?',
  'How many sixes have been hit?',
];

/** Minimal typing for the browser speech API, which TypeScript does not ship. */
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
}

export function AskBox({ matchId }: { matchId: string }) {
  const { token, user } = useAuth();
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const [voiceSupported, setVoiceSupported] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  useEffect(() => {
    const api = (window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    });
    const Recognition = api.SpeechRecognition ?? api.webkitSpeechRecognition;
    if (!Recognition) return;
    setVoiceSupported(true);
    const recognition = new Recognition();
    recognition.lang = 'en-IN';
    recognition.interimResults = false;
    recognition.onresult = (event) => {
      const transcript = event.results[0]?.[0]?.transcript ?? '';
      if (transcript) setQuestion(transcript);
    };
    recognition.onend = () => setListening(false);
    recognition.onerror = () => setListening(false);
    recognitionRef.current = recognition;
    return () => recognition.stop();
  }, []);

  const ask = async (text: string) => {
    if (!token || text.trim().length < 3) return;
    setAsking(true);
    setError(null);
    setAnswer(null);
    try {
      const result = await api.ask(matchId, token, text.trim());
      setAnswer(result.answer);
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
            onChange={(event) => setQuestion(event.target.value)}
            placeholder="Who is the top scorer?"
            aria-describedby="ask-help"
          />
          {voiceSupported && (
            <button
              type="button"
              className="btn-ghost"
              aria-pressed={listening}
              aria-label={listening ? 'Stop voice input' : 'Ask by voice'}
              onClick={() => {
                if (!recognitionRef.current) return;
                if (listening) {
                  recognitionRef.current.stop();
                  setListening(false);
                } else {
                  setListening(true);
                  recognitionRef.current.start();
                }
              }}
            >
              {listening ? 'Listening…' : 'Voice'}
            </button>
          )}
          <button type="submit" className="btn-primary" disabled={asking || question.trim().length < 3}>
            {asking ? 'Asking…' : 'Ask'}
          </button>
        </div>
        <p id="ask-help" className="mt-1 text-xs text-white/60">
          Answers come only from this match&apos;s recorded data.
        </p>
      </form>

      <ul className="mt-3 flex flex-wrap gap-2">
        {SUGGESTIONS.map((suggestion) => (
          <li key={suggestion}>
            <button
              type="button"
              className="rounded-full border border-white/15 px-3 py-1 text-xs text-pitch-100 hover:bg-white/10"
              onClick={() => {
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
        {answer && <p className="rounded-lg bg-white/5 px-3 py-2 text-sm">{answer}</p>}
        {error && (
          <p className="text-sm text-red-400" role="alert">
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
