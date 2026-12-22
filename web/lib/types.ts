export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: 'fan' | 'admin';
}

export interface Ball {
  matchId: string;
  seq: number;
  cycle: number;
  innings: number;
  over: number;
  ballInOver: number;
  isLegal: boolean;
  runsBat: number;
  extras: { type: string | null; runs: number };
  wicket: { kind: string; playerOut: string } | null;
  batter: string;
  nonStriker: string;
  bowler: string;
  battingTeam: string;
  bowlingTeam: string;
  timestamp: string;
  score: Score;
}

export interface Score {
  runs: number;
  wickets: number;
  overs: string;
  runRate: number;
}

export interface BatterLine {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  out: boolean;
  dismissal: string | null;
  strikeRate: number;
}

export interface BowlerLine {
  name: string;
  overs: string;
  runsConceded: number;
  wickets: number;
  economy: number;
  legalBalls: number;
}

export interface MatchSummary {
  id: string;
  name: string;
  venue: string;
  format: string;
  status: string;
  oversPerInnings: number;
  currentInnings: number;
  battingTeam: string;
  bowlingTeam: string;
  target: number | null;
  result: string | null;
  lastSeq: number;
}

export interface MatchState {
  match: Omit<MatchSummary, 'format' | 'lastSeq'>;
  score: Score;
  batters: BatterLine[];
  scorecard: BatterLine[];
  bowlers: BowlerLine[];
  striker: string | null;
  bowler: string | null;
  lastSeq: number;
  innings1: Score | null;
  innings2: Score | null;
}

export interface LeaderboardRow {
  rank: number;
  userId: string;
  userName: string;
  points: number;
  predictions: number;
}

export interface League {
  id: string;
  name: string;
  code: string;
  ownerId: string;
  ownerName: string;
  memberCount: number;
  isOwner: boolean;
  joinedAt: string | null;
}

export interface LeagueMember {
  userId: string;
  userName: string;
  joinedAt: string;
  isOwner: boolean;
}

/** A league's standings, as the socket pushes them after each over. */
export interface LeagueBoard {
  leagueId: string;
  leagueName: string;
  entries: LeaderboardRow[];
}

export interface ChatMessage {
  id: string;
  userId: string;
  userName: string;
  text: string;
  createdAt: string;
}

export interface Prediction {
  id: string;
  innings: number;
  over: number;
  bucket: Bucket;
  points: number;
  scored: boolean;
  actualRuns: number | null;
  actualBucket: string | null;
}

export type Bucket = '0-5' | '6-10' | '11+';

export const BUCKETS: Bucket[] = ['0-5', '6-10', '11+'];

/** The languages commentary can be delivered in. */
export type Lang = 'en' | 'hi' | 'hinglish';

export const LANGUAGES: Lang[] = ['en', 'hi', 'hinglish'];

export const LANGUAGE_LABELS: Record<Lang, string> = {
  en: 'English',
  hi: '\u0939\u093f\u0928\u094d\u0926\u0940',
  hinglish: 'Hinglish',
};

export type DataMode = 'full' | 'lite';

export interface CommentaryLine {
  ballSeq: number;
  text: string;
  source: 'llm' | 'template';
  lang?: Lang;
}

export interface DataUsage {
  sent: number;
  full: number;
  savedPct: number;
}

/** The five reactions a fan may send, in the order they are shown. */
export const REACTIONS = ['\u{1F525}', '\u{1F631}', '\u{1F44F}', '\u{1F602}', '\u{1F494}'] as const;

export type Reaction = (typeof REACTIONS)[number];

/** Read out instead of the emoji itself, which screen readers name poorly. */
export const REACTION_LABELS: Record<Reaction, string> = {
  '\u{1F525}': 'fire',
  '\u{1F631}': 'stunned',
  '\u{1F44F}': 'applause',
  '\u{1F602}': 'laughing',
  '\u{1F494}': 'heartbreak',
};

export type ReactionCounts = Partial<Record<Reaction, number>>;

export interface PulseView {
  seq: number;
  counts: ReactionCounts;
  top: { emoji: Reaction; count: number }[];
  total: number;
  /** 0-100: how loud the crowd is against the loudest this match has been. */
  intensity: number;
}

export interface WinProbabilityPoint {
  seq: number;
  innings: number;
  over: number;
  ballInOver: number;
  battingTeamPct: number;
  bowlingTeamPct: number;
  battingTeam: string;
}

export interface TurningPoint {
  seq: number;
  innings: number;
  over: number;
  ballInOver: number;
  swing: number;
  before: number;
  after: number;
  battingTeam: string;
  description: string;
}

export interface CatchupFacts {
  fromSeq: number;
  toSeq: number;
  balls: number;
  legalBalls: number;
  runs: number;
  wickets: number;
  fours: number;
  sixes: number;
  extras: number;
  dismissals: { playerOut: string; kind: string }[];
  topScorer: { name: string; runs: number; balls: number } | null;
  topBowler: { name: string; wickets: number } | null;
  battingTeam: string;
  scoreAfter: { runs: number; wickets: number; overs: string };
  winProbabilityFrom: number | null;
  winProbabilityTo: number | null;
}

export interface CatchupRecap {
  text: string;
  source: 'llm' | 'template';
  facts: CatchupFacts | null;
}

/** What `GET /api/metrics` reports. Admin only; see the /admin page. */
export interface MetricsSample {
  count: number;
  mean: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

export interface MetricsSnapshot {
  instanceId: string;
  uptimeSeconds: number;
  sockets: {
    total: number;
    byMatch: Record<string, { total: number; full: number; lite: number; catchingUp: number }>;
  };
  balls: {
    broadcast: number;
    deliveries: number;
    fanoutMs: MetricsSample;
    sendFailures: number;
    backpressureSkips: number;
    slowSocketsClosed: number;
  };
  replay: { connects: number; ballsTotal: number; balls: MetricsSample };
  llm: Record<
    string,
    { calls: number; llm: number; fallback: number; timeout: number; latency: MetricsSample }
  >;
  moderation: { checked: number; blocked: number };
  rateLimits: Record<string, number>;
  push: { sent: number; failed: number; removed: number };
  process: {
    rssMb: number;
    heapUsedMb: number;
    externalMb: number;
    cpuPercent: number;
    eventLoopLagMs: {
      mean: number;
      p50: number;
      p95: number;
      p99: number;
      max: number;
      resolutionMs: number;
    };
  };
}
