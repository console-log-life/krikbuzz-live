'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { WS_URL, api } from './api';
import type {
  Ball,
  ChatMessage,
  CommentaryLine,
  LeaderboardRow,
  MatchState,
  CatchupRecap,
  Score,
  TurningPoint,
  WinProbabilityPoint,
} from './types';

export type ConnectionStatus = 'connecting' | 'live' | 'reconnecting' | 'offline';

export interface OverEnd {
  innings: number;
  over: number;
  runsInOver: number;
  bucket: string;
}

export interface InningsSummary {
  innings: number;
  highlights: string[];
  score: Score;
}

const MAX_FEED = 60;
/** The worm keeps the whole match; a T20 is at most a few hundred points. */
const MAX_SERIES = 600;
const MAX_CHAT = 60;
/** Backoff schedule for reconnects, in milliseconds. */
const BACKOFF = [1_000, 2_000, 4_000, 8_000, 15_000];

export interface MatchFeed {
  status: ConnectionStatus;
  balls: Ball[];
  commentary: Record<number, CommentaryLine>;
  chat: ChatMessage[];
  leaderboard: LeaderboardRow[];
  state: MatchState | null;
  lastSeq: number;
  overEnd: OverEnd | null;
  inningsSummary: InningsSummary | null;
  recap: CatchupRecap | null;
  dismissRecap: () => void;
  winSeries: WinProbabilityPoint[];
  winCurrent: WinProbabilityPoint | null;
  turningPoints: TurningPoint[];
  turningPointsError: string | null;
  refreshTurningPoints: () => void;
  loading: boolean;
  error: string | null;
  reload: () => void;
}

/**
 * The live feed.
 *
 * State is loaded once over HTTP, then kept current over the WebSocket. The
 * highest `seq` seen is remembered, so a reconnect asks for `since=lastSeq` and
 * the server replays exactly what was missed; anything at or below that seq is
 * dropped, which makes a duplicate harmless.
 */
export function useMatchFeed(matchId: string): MatchFeed {
  const [status, setStatus] = useState<ConnectionStatus>('connecting');
  const [balls, setBalls] = useState<Ball[]>([]);
  const [commentary, setCommentary] = useState<Record<number, CommentaryLine>>({});
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardRow[]>([]);
  const [state, setState] = useState<MatchState | null>(null);
  const [lastSeq, setLastSeq] = useState(0);
  const [overEnd, setOverEnd] = useState<OverEnd | null>(null);
  const [inningsSummary, setInningsSummary] = useState<InningsSummary | null>(null);
  const [recap, setRecap] = useState<CatchupRecap | null>(null);
  const [winSeries, setWinSeries] = useState<WinProbabilityPoint[]>([]);
  const [turningPoints, setTurningPoints] = useState<TurningPoint[]>([]);
  const [turningPointsError, setTurningPointsError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const lastSeqRef = useRef(0);
  const socketRef = useRef<WebSocket | null>(null);
  const retryRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closedRef = useRef(false);

  const reload = useCallback(() => setReloadKey((key) => key + 1), []);
  const dismissRecap = useCallback(() => setRecap(null), []);

  const refreshTurningPoints = useCallback(() => {
    setTurningPointsError(null);
    api
      .turningPoints(matchId)
      .then(({ turningPoints: points }) => setTurningPoints(points))
      .catch((err: Error) => setTurningPointsError(err.message));
  }, [matchId]);

  const applyBall = useCallback((ball: Ball) => {
    // Dedupe: a ball at or below the high-water mark has already been shown.
    if (ball.seq <= lastSeqRef.current) return;
    lastSeqRef.current = ball.seq;
    setLastSeq(ball.seq);
    setBalls((previous) => [...previous, ball].slice(-MAX_FEED));
    setState((previous) =>
      previous
        ? {
            ...previous,
            score: ball.score,
            striker: ball.batter,
            bowler: ball.bowler,
            lastSeq: ball.seq,
            match: { ...previous.match, currentInnings: ball.innings },
          }
        : previous,
    );
  }, []);

  // Initial load: the scoreboard, the recent feed, chat and the leaderboard.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    Promise.all([
      api.state(matchId),
      api.balls(matchId, 0),
      api.commentary(matchId, 0),
      api.chatHistory(matchId),
      api.leaderboard(matchId),
      api.winProbability(matchId, 0),
      api.turningPoints(matchId),
    ])
      .then(([
        stateResult,
        ballsResult,
        commentaryResult,
        chatResult,
        boardResult,
        winResult,
        turningResult,
      ]) => {
        if (cancelled) return;
        const recent = ballsResult.balls.slice(-MAX_FEED);
        const highest = recent.length > 0 ? (recent[recent.length - 1] as Ball).seq : 0;
        lastSeqRef.current = highest;
        setLastSeq(highest);
        setState(stateResult);
        setBalls(recent);
        setCommentary(
          Object.fromEntries(commentaryResult.commentary.map((line) => [line.ballSeq, line])),
        );
        setChat(chatResult.messages.slice(-MAX_CHAT));
        setLeaderboard(boardResult.leaderboard);
        setWinSeries(winResult.series.slice(-MAX_SERIES));
        setTurningPoints(turningResult.turningPoints);
        setLoading(false);
      })
      .catch((err: Error) => {
        if (cancelled) return;
        setError(err.message);
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [matchId, reloadKey]);

  // The socket, with exponential backoff on reconnect.
  useEffect(() => {
    closedRef.current = false;

    const connect = () => {
      if (closedRef.current) return;
      const url = `${WS_URL}?matchId=${encodeURIComponent(matchId)}&since=${lastSeqRef.current}`;
      setStatus(retryRef.current === 0 ? 'connecting' : 'reconnecting');

      let socket: WebSocket;
      try {
        socket = new WebSocket(url);
      } catch {
        scheduleReconnect();
        return;
      }
      socketRef.current = socket;

      socket.onopen = () => {
        retryRef.current = 0;
        setStatus('live');
      };

      socket.onmessage = (event) => {
        let message: Record<string, unknown>;
        try {
          message = JSON.parse(event.data as string) as Record<string, unknown>;
        } catch {
          return;
        }

        switch (message['type']) {
          case 'ball':
            applyBall(message['ball'] as Ball);
            break;
          case 'commentary': {
            const line = message as unknown as CommentaryLine;
            setCommentary((previous) => ({ ...previous, [line.ballSeq]: line }));
            break;
          }
          case 'chat':
            setChat((previous) =>
              [...previous, message['message'] as ChatMessage].slice(-MAX_CHAT),
            );
            break;
          case 'catchup':
            setRecap({
              text: message['text'] as string,
              source: message['source'] as 'llm' | 'template',
              facts: (message['facts'] as CatchupRecap['facts']) ?? null,
            });
            break;
          case 'win_probability': {
            const point = message as unknown as WinProbabilityPoint;
            setWinSeries((previous) => {
              // The series is keyed by ball seq, so a repeat is simply ignored.
              if (previous.some((existing) => existing.seq === point.seq)) return previous;
              return [...previous, point].slice(-MAX_SERIES);
            });
            break;
          }
          case 'leaderboard':
            setLeaderboard(message['entries'] as LeaderboardRow[]);
            break;
          case 'over_end':
            // Once an over, cheap, and off the ball path.
            refreshTurningPoints();
            setOverEnd({
              innings: message['innings'] as number,
              over: message['over'] as number,
              runsInOver: message['runsInOver'] as number,
              bucket: message['bucket'] as string,
            });
            break;
          case 'innings_summary':
            setInningsSummary({
              innings: message['innings'] as number,
              highlights: message['highlights'] as string[],
              score: message['score'] as Score,
            });
            break;
          default:
            break;
        }
      };

      socket.onclose = () => {
        socketRef.current = null;
        if (closedRef.current) return;
        scheduleReconnect();
      };

      socket.onerror = () => {
        socket.close();
      };
    };

    const scheduleReconnect = () => {
      if (closedRef.current) return;
      setStatus(retryRef.current >= BACKOFF.length ? 'offline' : 'reconnecting');
      const wait = BACKOFF[Math.min(retryRef.current, BACKOFF.length - 1)] as number;
      retryRef.current += 1;
      // A little jitter so a thousand fans do not all come back at once.
      const jitter = Math.floor(Math.random() * 400);
      timerRef.current = setTimeout(connect, wait + jitter);
    };

    connect();

    return () => {
      closedRef.current = true;
      if (timerRef.current) clearTimeout(timerRef.current);
      socketRef.current?.close();
      socketRef.current = null;
    };
  }, [matchId, applyBall, refreshTurningPoints]);

  return {
    status,
    balls,
    commentary,
    chat,
    leaderboard,
    state,
    lastSeq,
    overEnd,
    inningsSummary,
    recap,
    dismissRecap,
    winSeries,
    winCurrent: winSeries.length > 0 ? (winSeries[winSeries.length - 1] as WinProbabilityPoint) : null,
    turningPoints,
    turningPointsError,
    refreshTurningPoints,
    loading,
    error,
    reload,
  };
}
