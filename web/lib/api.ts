import type {
  Ball,
  CatchupRecap,
  TurningPoint,
  WinProbabilityPoint,
  ChatMessage,
  CommentaryLine,
  Lang,
  LeaderboardRow,
  League,
  LeagueMember,
  MatchState,
  MetricsSnapshot,
  MatchSummary,
  Prediction,
  PublicUser,
  PulseView,
  Reaction,
} from './types';

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

export const WS_URL =
  process.env.NEXT_PUBLIC_WS_URL ?? API_URL.replace(/^http/, 'ws').replace(/\/$/, '') + '/ws';

/** An error carrying the server's JSON error code, so the UI can react to it. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  token?: string | null;
  signal?: AbortSignal;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      method: options.method ?? 'GET',
      headers: {
        ...(options.body ? { 'content-type': 'application/json' } : {}),
        ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
      cache: 'no-store',
    });
  } catch {
    throw new ApiError(0, 'network_error', 'Could not reach the server. Check your connection.');
  }

  if (response.status === 204) return undefined as T;

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = (data as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(
      response.status,
      error?.code ?? 'unknown_error',
      error?.message ?? `Request failed with status ${response.status}.`,
    );
  }
  return data as T;
}

export const api = {
  signup: (body: { email: string; password: string; name: string }) =>
    request<{ token: string; user: PublicUser }>('/api/auth/signup', { method: 'POST', body }),

  login: (body: { email: string; password: string }) =>
    request<{ token: string; user: PublicUser }>('/api/auth/login', { method: 'POST', body }),

  me: (token: string) => request<{ user: PublicUser }>('/api/auth/me', { token }),

  matches: () => request<{ matches: MatchSummary[] }>('/api/matches'),

  state: (id: string) => request<MatchState>(`/api/matches/${id}/state`),

  balls: (id: string, since = 0, limit = 30, latest = false) =>
    request<{ balls: Ball[] }>(
      `/api/matches/${id}/balls?since=${since}&limit=${limit}${latest ? '&latest=1' : ''}`,
    ),

  commentary: (id: string, since = 0, lang: Lang = 'en') =>
    request<{ commentary: CommentaryLine[]; lang: Lang }>(
      `/api/matches/${id}/commentary?since=${since}&lang=${lang}`,
    ),

  catchup: (id: string, since: number) =>
    request<{ recap: CatchupRecap | null }>(`/api/matches/${id}/catchup?since=${since}`),

  winProbability: (id: string, since = 0) =>
    request<{ series: WinProbabilityPoint[] }>(
      `/api/matches/${id}/win-probability?since=${since}`,
    ),

  turningPoints: (id: string) =>
    request<{ turningPoints: TurningPoint[] }>(`/api/matches/${id}/turning-points`),

  pulse: (id: string, seq?: number) =>
    request<{ pulse: PulseView }>(
      `/api/matches/${id}/pulse${seq === undefined ? '' : `?seq=${seq}`}`,
    ),

  react: (id: string, token: string, seq: number, emoji: Reaction) =>
    request<{ pulse: PulseView; yours: Reaction }>(`/api/matches/${id}/react`, {
      method: 'POST',
      token,
      body: { seq, emoji },
    }),

  leaderboard: (id: string) =>
    request<{ leaderboard: LeaderboardRow[] }>(`/api/matches/${id}/leaderboard`),

  chatHistory: (id: string) => request<{ messages: ChatMessage[] }>(`/api/matches/${id}/chat`),

  sendChat: (id: string, token: string, text: string) =>
    request<{ message: ChatMessage }>(`/api/matches/${id}/chat`, {
      method: 'POST',
      token,
      body: { text },
    }),

  predict: (id: string, token: string, body: { innings: number; over: number; bucket: string }) =>
    request<{ prediction: Prediction }>(`/api/matches/${id}/predictions`, {
      method: 'POST',
      token,
      body,
    }),

  myPredictions: (id: string, token: string) =>
    request<{ predictions: Prediction[] }>(`/api/matches/${id}/predictions`, { token }),

  ask: (id: string, token: string, question: string) =>
    request<{ answer: string; tool: string | null; source: string }>(`/api/matches/${id}/ask`, {
      method: 'POST',
      token,
      body: { question },
    }),

  pushKey: () =>
    request<{ enabled: boolean; reason: string | null; publicKey: string | null }>('/api/push/key'),

  pushSubscribe: (
    token: string,
    matchId: string,
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  ) =>
    request<{ subscribed: boolean; matchId: string }>('/api/push/subscribe', {
      method: 'POST',
      token,
      body: { matchId, subscription },
    }),

  pushUnsubscribe: (token: string, endpoint: string) =>
    request<{ removed: number }>('/api/push/subscribe', {
      method: 'DELETE',
      token,
      body: { endpoint },
    }),

  leagues: (token: string) => request<{ leagues: League[] }>('/api/leagues', { token }),

  createLeague: (token: string, name: string) =>
    request<{ league: League }>('/api/leagues', { method: 'POST', token, body: { name } }),

  joinLeague: (token: string, code: string) =>
    request<{ league: League }>('/api/leagues/join', { method: 'POST', token, body: { code } }),

  league: (token: string, leagueId: string) =>
    request<{ league: League; members: LeagueMember[] }>(`/api/leagues/${leagueId}`, { token }),

  leagueLeaderboard: (token: string, leagueId: string, matchId: string) =>
    request<{ league: League; leaderboard: LeaderboardRow[] }>(
      `/api/leagues/${leagueId}/leaderboard?matchId=${matchId}`,
      { token },
    ),

  renameLeague: (token: string, leagueId: string, name: string) =>
    request<{ league: League }>(`/api/leagues/${leagueId}`, {
      method: 'PATCH',
      token,
      body: { name },
    }),

  leaveLeague: (token: string, leagueId: string) =>
    request<{ removed: boolean; deleted: boolean }>(`/api/leagues/${leagueId}/members/me`, {
      method: 'DELETE',
      token,
    }),

  removeLeagueMember: (token: string, leagueId: string, userId: string) =>
    request<{ removed: boolean; deleted: boolean }>(
      `/api/leagues/${leagueId}/members/${userId}`,
      { method: 'DELETE', token },
    ),

  metrics: (token: string, signal?: AbortSignal) =>
    request<MetricsSnapshot>('/api/metrics', { token, signal }),

  resetMetrics: (token: string) =>
    request<{ reset: boolean }>('/api/metrics/reset', { method: 'POST', token }),

  simulate: (id: string, token: string, body: { action: string; intervalMs?: number }) =>
    request<{ simulator: { running: boolean; intervalMs: number } }>(
      `/api/matches/${id}/simulate`,
      { method: 'POST', token, body },
    ),
};
