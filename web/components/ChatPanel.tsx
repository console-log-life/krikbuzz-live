'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ApiError, api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import type { ChatMessage } from '@/lib/types';

const MAX_LENGTH = 280;

export function ChatPanel({
  matchId,
  messages,
  loading,
}: {
  matchId: string;
  messages: ChatMessage[];
  loading: boolean;
}) {
  const { token, user } = useAuth();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);

  // Follow the conversation as it grows.
  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messages.length]);

  const send = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!token || text.trim().length === 0) return;
    setSending(true);
    setError(null);
    try {
      await api.sendChat(matchId, token, text.trim());
      setText('');
    } catch (err) {
      const apiError = err as ApiError;
      setError(
        apiError.status === 429
          ? 'Slow down a moment: five messages per ten seconds.'
          : apiError.status === 422
            ? 'That message was blocked by moderation.'
            : apiError.message,
      );
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="card flex flex-col" aria-label="Fan chat">
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-white/60">
        Fan chat
      </h2>

      {loading ? (
        <div className="space-y-2" aria-busy="true">
          {[0, 1, 2].map((key) => (
            <div key={key} className="skeleton h-6 w-full" />
          ))}
        </div>
      ) : (
        <ul
          ref={listRef}
          className="mb-3 max-h-64 space-y-2 overflow-y-auto pr-1 text-sm"
          aria-live="polite"
          aria-relevant="additions"
        >
          {messages.length === 0 ? (
            <li className="text-white/50">No messages yet. Say something about the match.</li>
          ) : (
            messages.map((message) => (
              <li key={message.id}>
                <span className="font-semibold text-pitch-100">{message.userName}</span>{' '}
                <span className="text-white/85">{message.text}</span>
              </li>
            ))
          )}
        </ul>
      )}

      {user && token ? (
        <form onSubmit={send} className="mt-auto">
          <label className="label" htmlFor="chat-input">
            Your message
          </label>
          <div className="flex gap-2">
            <input
              id="chat-input"
              name="message"
              className="input"
              value={text}
              maxLength={MAX_LENGTH}
              onChange={(event) => setText(event.target.value)}
              placeholder="Great shot!"
              autoComplete="off"
              aria-describedby="chat-help"
            />
            <button type="submit" className="btn-primary" disabled={sending || text.trim() === ''}>
              {sending ? 'Sending…' : 'Send'}
            </button>
          </div>
          <p id="chat-help" className="mt-1 text-xs text-white/60">
            {MAX_LENGTH - text.length} characters left · five messages per ten seconds
          </p>
          {error && (
            <p className="mt-1 text-sm text-red-400" role="alert">
              {error}
            </p>
          )}
        </form>
      ) : (
        <p className="mt-auto text-sm text-white/70">
          <Link href="/login" className="font-semibold text-pitch-300 underline">
            Sign in
          </Link>{' '}
          to join the chat.
        </p>
      )}
    </section>
  );
}
