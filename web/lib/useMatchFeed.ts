'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { WS_URL, api } from './api';
import {
  decodeLiteBall,
  decodeLiteWinProbability,
  isLiteBall,
  type LiteBall,
  type LiteContext,
  type LiteWinProbability,
} from './lite';
import type {
  Ball,
  ChatMessage,
  CommentaryLine,
  DataMode,
  DataUsage,
  Lang,
  LeaderboardRow,
  LeagueBoard,
  MatchState,
  CatchupRecap,
  PulseView,
  ReactionCounts,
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

/** Shown in the ball feed, and asked for on load: five overs of history is
 * what a fan scrolls, and every row costs layout on a phone. */
const MAX_FEED = 30;
/** The worm keeps the whole match; a T20 is at most a few hundred points. */
const MAX_SERIES = 600;
const MAX_CHAT = 30;
/** Backoff schedule for reconnects, in milliseconds. */
const BACKOFF = [1_000, 2_000, 4_000, 8_000, 15_000];

export interface MatchFeedOptions {
  /** The language commentary is delivered in. Default English. */
  lang?: Lang;
  /** `lite` asks the server for the compact encoding. Default `full`. */
  mode?: DataMode;
  /**
   * The fan's token. Only used so the server can address messages meant for
   * this fan, such as a private league's standings; the feed itself is public.
   */
  token?: string | null;
}

export interface MatchFeed {
  status: ConnectionStatus;
  balls: Ball[];
  commentary: Record<number, CommentaryLine>;
  commentaryLoading: boolean;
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
  dataUsage: DataUsage | null;
  pulse: PulseView | null;
  /** Standings of the fan's private leagues, by league id, pushed each over. */
  leagueBoards: Record<string, LeagueBoard>;
  /** The crowd's reaction counts, by ball seq, as the pulse reports them. */
  reactions: Record<number, ReactionCounts>;
  applyPulse: (pulse: PulseView) => void;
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
 *
 * Changing the language or turning Data Saver on reconnects with that same
 * `since`, so the switch costs nothing but the balls bowled in the meantime.
 */
export function useMatchFeed(matchId: string, options: MatchFeedOptions = {}): MatchFeed {
  const lang: Lang = options.lang ?? 'en';
  const mode: DataMode = options.mode ?? 'full';
  const token = options.token ?? null;

  const [status, setStatus] = useState<ConnectionStatus>('connecting');
  const [balls, setBalls] = useState<Ball[]>([]);
  const [commentary, setCommentary] = useState<Record<number, CommentaryLine>>({});
  const [commentaryLoading, setCommentaryLoading] = useState(true);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardRow[]>([]);
  const [state, setState] = useState<MatchState | null>(null);
  const [lastSeq, setLastSeq] = useState(0);
  // The socket waits for the first state read, so it can ask for the balls
  // after the ones already on the page instead of asking for all of them.
  const [seeded, setSeeded] = useState(false);
  const [overEnd, setOverEnd] = useState<OverEnd | null>(null);
  const [inningsSummary, setInningsSummary] = useState<InningsSummary | null>(null);
  const [recap, setRecap] = useState<CatchupRecap | null>(null);
  const [winSeries, setWinSeries] = useState<WinProbabilityPoint[]>([]);
  const [turningPoints, setTurningPoints] = useState<TurningPoint[]>([]);
  const [turningPointsError, setTurningPointsError] = useState<string | null>(null);
  const [dataUsage, setDataUsage] = useState<DataUsage | null>(null);
  const [pulse, setPulse] = useState<PulseView | null>(null);
  const [leagueBoards, setLeagueBoards] = useState<Record<string, LeagueBoard>>({});
  const [reactions, setReactions] = useState<Record<number, ReactionCounts>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const lastSeqRef = useRef(0);
  const socketRef = useRef<WebSocket | null>(null);
  const retryRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closedRef = useRef(false);
  /** Recent balls, for decoding a compact win probability reading. */
  const recentRef = useRef<Ball[]>([]);
  /** The squad and team names a Data Saver socket is given in `hello`. */
  const liteRef = useRef<LiteContext>({ matchId, roster: [], teams: ['', ''] });

  const reload = useCallback(() => setReloadKey((key) => key + 1), []);

  /** Shows a fan their own tap at once, before the next aggregated pulse. */
  const applyPulse = useCallback((next: PulseView) => {
    setPulse((previous) => (previous && previous.seq > next.seq ? previous : next));
    setReactions((previous) => ({ ...previous, [next.seq]: next.counts }));
  }, []);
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
    recentRef.current = [...recentRef.current, ball].slice(-MAX_FEED);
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
      api.balls(matchId, 0, MAX_FEED, true),
      api.chatHistory(matchId),
      api.leaderboard(matchId),
      api.winProbability(matchId, 0),
      api.turningPoints(matchId),
      api.pulse(matchId),
    ])
      .then(([
        stateResult,
        ballsResult,
        chatResult,
        boardResult,
        winResult,
        turningResult,
        pulseResult,
      ]) => {
        if (cancelled) return;
        const recent = ballsResult.balls.slice(-MAX_FEED);
        const highest = recent.length > 0 ? (recent[recent.length - 1] as Ball).seq : 0;
        lastSeqRef.current = highest;
        recentRef.current = recent;
        setLastSeq(highest);
        setState(stateResult);
        setBalls(recent);
        setChat(chatResult.messages.slice(-MAX_CHAT));
        setLeaderboard(boardResult.leaderboard);
        setWinSeries(winResult.series.slice(-MAX_SERIES));
        setTurningPoints(turningResult.turningPoints);
        setPulse(pulseResult.pulse);
        if (pulseResult.pulse.seq > 0) {
          setReactions({ [pulseResult.pulse.seq]: pulseResult.pulse.counts });
        }
        setLoading(false);
        setSeeded(true);
      })
      .catch((err: Error) => {
        if (cancelled) return;
        setError(err.message);
        setLoading(false);
        // Even with no state to start from, the fan gets the live feed.
        setSeeded(true);
      });

    return () => {
      cancelled = true;
    };
  }, [matchId, reloadKey]);

  // Commentary is per language, so it reloads when the fan switches.
  useEffect(() => {
    let cancelled = false;
    setCommentaryLoading(true);
    setCommentary({});

    api
      .commentary(matchId, 0, lang)
      .then((result) => {
        if (cancelled) return;
        setCommentary(Object.fromEntries(result.commentary.map((line) => [line.ballSeq, line])));
        setCommentaryLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        // Commentary is a nicety: the feed carries on without it.
        setCommentaryLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [matchId, lang, reloadKey]);

  // The socket, with exponential backoff on reconnect.
  useEffect(() => {
    // Opening before the first read would mean `since=0`: the server would
    // replay the whole match over the socket and the fan would be told what
    // they "missed" on a page they have only just opened.
    if (!seeded) return;
    closedRef.current = false;
    liteRef.current = { matchId, roster: [], teams: ['', ''] };

    const connect = () => {
      if (closedRef.current) return;
      const params = new URLSearchParams({
        matchId,
        since: String(lastSeqRef.current),
        lang,
      });
      if (mode === 'lite') params.set('mode', 'lite');
      if (token) params.set('token', token);
      const url = `${WS_URL}?${params.toString()}`;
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
          case 'hello':
            if (Array.isArray(message['roster'])) {
              liteRef.current = {
                matchId,
                roster: message['roster'] as string[],
                teams: (message['teams'] as [string, string]) ?? ['', ''],
              };
            }
            break;
          case 'ball':
            // A Data Saver ball keeps the same type and seq, with short keys.
            applyBall(
              isLiteBall(message)
                ? decodeLiteBall(message as unknown as LiteBall, liteRef.current)
                : (message['ball'] as Ball),
            );
            break;
          case 'commentary': {
            const line = message as unknown as CommentaryLine;
            setCommentary((previous) => ({ ...previous, [line.ballSeq]: line }));
            break;
          }
          case 'chat':
            setChat((previous) => {
              const incoming = message['message'] as ChatMessage;
              // The history fetch and this broadcast can both carry the same
              // message when one arrives while the other is in flight, so the
              // id decides - the same way the ball feed and the worm do it.
              if (previous.some((existing) => existing.id === incoming.id)) return previous;
              return [...previous, incoming].slice(-MAX_CHAT);
            });
            break;
          case 'catchup':
            setRecap({
              text: message['text'] as string,
              source: message['source'] as 'llm' | 'template',
              facts: (message['facts'] as CatchupRecap['facts']) ?? null,
            });
            break;
          case 'win_probability': {
            const point =
              message['battingTeamPct'] === undefined
                ? decodeLiteWinProbability(
                    message as unknown as LiteWinProbability,
                    recentRef.current.find((ball) => ball.seq === message['seq']),
                  )
                : (message as unknown as WinProbabilityPoint);
            setWinSeries((previous) => {
              // The series is keyed by ball seq, so a repeat is simply ignored.
              if (previous.some((existing) => existing.seq === point.seq)) return previous;
              return [...previous, point].slice(-MAX_SERIES);
            });
            break;
          }
          case 'pulse': {
            const next: PulseView = {
              seq: message['seq'] as number,
              counts: (message['counts'] as ReactionCounts) ?? {},
              top: [],
              total: (message['total'] as number) ?? 0,
              intensity: (message['intensity'] as number) ?? 0,
            };
            setPulse(next);
            // Every ball still open for reactions, so a late tap on the
            // previous delivery updates its chips too.
            const open =
              (message['balls'] as { seq: number; counts: ReactionCounts }[] | undefined) ?? [
                { seq: next.seq, counts: next.counts },
              ];
            setReactions((previous) => {
              const merged = { ...previous };
              for (const ball of open) merged[ball.seq] = ball.counts;
              return merged;
            });
            break;
          }
          case 'league_leaderboard': {
            const board: LeagueBoard = {
              leagueId: message['leagueId'] as string,
              leagueName: message['leagueName'] as string,
              entries: (message['entries'] as LeagueBoard['entries']) ?? [],
            };
            setLeagueBoards((previous) => ({ ...previous, [board.leagueId]: board }));
            break;
          }
          case 'shutdown':
            // A planned restart. The socket closes right after this; the
            // backoff below reconnects with the seq already seen, so the
            // replay covers the gap.
            setStatus('reconnecting');
            break;
          case 'data_usage':
            setDataUsage({
              sent: message['sent'] as number,
              full: message['full'] as number,
              savedPct: message['savedPct'] as number,
            });
            break;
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
  }, [matchId, lang, mode, token, seeded, applyBall, refreshTurningPoints]);

  const winCurrent = useMemo(
    () => (winSeries.length > 0 ? (winSeries[winSeries.length - 1] as WinProbabilityPoint) : null),
    [winSeries],
  );

  return {
    status,
    balls,
    commentary,
    commentaryLoading,
    chat,
    leaderboard,
    state,
    lastSeq,
    overEnd,
    inningsSummary,
    recap,
    dismissRecap,
    winSeries,
    winCurrent,
    turningPoints,
    turningPointsError,
    refreshTurningPoints,
    dataUsage,
    pulse,
    leagueBoards,
    reactions,
    applyPulse,
    loading,
    error,
    reload,
  };
}
