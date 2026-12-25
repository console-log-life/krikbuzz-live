'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Asking the match out loud, and hearing the answer back.
 *
 * Both halves are browser APIs that TypeScript does not ship types for and that
 * not every browser has, so each hook reports `supported` and the UI only shows
 * a control when it is true. Nothing here is required to use the feature: the
 * text box answers the same questions.
 */

/** The slice of the Web Speech API this app uses. */
interface RecognitionResult {
  readonly isFinal: boolean;
  readonly length: number;
  [index: number]: { transcript: string };
}

interface RecognitionEvent {
  readonly resultIndex: number;
  readonly results: { readonly length: number; [index: number]: RecognitionResult };
}

interface RecognitionErrorEvent {
  readonly error: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((event: RecognitionEvent) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: RecognitionErrorEvent) => void) | null;
}

type SpeechWindow = typeof globalThis & {
  SpeechRecognition?: new () => SpeechRecognitionLike;
  webkitSpeechRecognition?: new () => SpeechRecognitionLike;
};

/** Plain English for the handful of failures that actually happen. */
function messageFor(error: string): string {
  switch (error) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone access was blocked. Allow it in the browser, or type the question instead.';
    case 'no-speech':
      return 'I did not catch that. Try again, or type the question.';
    case 'audio-capture':
      return 'No microphone found. Type the question instead.';
    case 'network':
      return 'Speech recognition needs a connection. Type the question instead.';
    case 'aborted':
      return '';
    default:
      return 'Voice input stopped working. Type the question instead.';
  }
}

export interface VoiceInput {
  /** False when the browser has no speech recognition: hide the control. */
  supported: boolean;
  listening: boolean;
  /** What has been heard so far, while the fan is still speaking. */
  interim: string;
  error: string | null;
  start: () => void;
  stop: () => void;
}

/**
 * Listens once and hands back what was said.
 *
 * `onResult` fires with the final transcript, which is what the caller sends as
 * the question — the fan never has to touch the page to ask.
 */
export function useVoiceInput({
  lang = 'en-IN',
  onResult,
}: {
  lang?: string;
  onResult: (transcript: string) => void;
}): VoiceInput {
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState('');
  const [error, setError] = useState<string | null>(null);
  const recognition = useRef<SpeechRecognitionLike | null>(null);
  // Kept in a ref so restarting is never needed when the caller re-renders.
  const handle = useRef(onResult);
  handle.current = onResult;

  useEffect(() => {
    const speech = window as SpeechWindow;
    const Recognition = speech.SpeechRecognition ?? speech.webkitSpeechRecognition;
    if (!Recognition) return;

    const instance = new Recognition();
    instance.lang = lang;
    instance.continuous = false;
    instance.interimResults = true;
    instance.maxAlternatives = 1;

    instance.onresult = (event) => {
      let heard = '';
      let final = '';
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        const transcript = result?.[0]?.transcript ?? '';
        if (result?.isFinal) final += transcript;
        else heard += transcript;
      }
      setInterim(final || heard);
      if (final.trim()) {
        setListening(false);
        instance.stop();
        handle.current(final.trim());
      }
    };

    instance.onend = () => setListening(false);
    instance.onerror = (event) => {
      setListening(false);
      const message = messageFor(event.error);
      if (message) setError(message);
    };

    recognition.current = instance;
    setSupported(true);

    return () => {
      instance.onresult = null;
      instance.onend = null;
      instance.onerror = null;
      instance.abort();
      recognition.current = null;
    };
  }, [lang]);

  const start = useCallback(() => {
    const instance = recognition.current;
    if (!instance) return;
    setError(null);
    setInterim('');
    setListening(true);
    try {
      instance.start();
    } catch {
      // Already listening: the browser throws rather than ignoring it.
      setListening(true);
    }
  }, []);

  const stop = useCallback(() => {
    recognition.current?.stop();
    setListening(false);
  }, []);

  return { supported, listening, interim, error, start, stop };
}

export interface Speaker {
  supported: boolean;
  speaking: boolean;
  speak: (text: string) => void;
  cancel: () => void;
}

/** Reads an answer out, so a fan watching the match never has to look down. */
export function useSpeech(lang = 'en-IN'): Speaker {
  const [supported, setSupported] = useState(false);
  const [speaking, setSpeaking] = useState(false);

  useEffect(() => {
    setSupported(typeof window !== 'undefined' && 'speechSynthesis' in window);
    return () => {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  const speak = useCallback(
    (text: string) => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
      // One answer at a time: a new question cuts off the previous answer.
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = lang;
      utterance.rate = 1.05;
      utterance.onend = () => setSpeaking(false);
      utterance.onerror = () => setSpeaking(false);
      setSpeaking(true);
      window.speechSynthesis.speak(utterance);
    },
    [lang],
  );

  const cancel = useCallback(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    setSpeaking(false);
  }, []);

  return { supported, speaking, speak, cancel };
}
