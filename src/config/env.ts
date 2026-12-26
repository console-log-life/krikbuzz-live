import dotenv from 'dotenv';

dotenv.config();

function num(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * The providers this app can talk to, and where each one keeps its key.
 *
 * All three speak the same OpenAI-compatible `/chat/completions` shape, so the
 * provider is a base URL, a key and a model name rather than a code path —
 * Gemini through its OpenAI-compatible endpoint, OpenRouter natively. Which one
 * is in use is `LLM_PROVIDER`; `LLM_API_KEY`, `LLM_MODEL` and `LLM_BASE_URL`
 * override any preset, and the older `GROQ_*` names still work.
 *
 * Check the model name against the key before trusting it: a name the account
 * cannot reach answers 404 and every feature quietly serves its fallback.
 */
export const LLM_PRESETS = {
  groq: {
    keyName: 'GROQ_API_KEY',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'qwen/qwen3.8-27b',
  },
  gemini: {
    keyName: 'GEMINI_API_KEY',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-3.5-flash-lite',
  },
  openrouter: {
    keyName: 'OPENROUTER_API_KEY',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'meta-llama/llama-3.3-70b-instruct',
  },
} as const;

export type LlmProviderName = keyof typeof LLM_PRESETS;

function providerName(value: string | undefined): LlmProviderName {
  const name = (value ?? 'groq').trim().toLowerCase();
  return name in LLM_PRESETS ? (name as LlmProviderName) : 'groq';
}

const provider = providerName(process.env.LLM_PROVIDER);
const preset = LLM_PRESETS[provider];

export const env = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: num(process.env.PORT, 4000),
  mongoUri: process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27017/krikbuzz',
  jwtSecret: process.env.JWT_SECRET ?? 'dev-only-secret-change-me',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? '7d',
  adminEmail: process.env.ADMIN_EMAIL ?? 'admin@krikbuzz.local',
  adminPassword: process.env.ADMIN_PASSWORD ?? 'admin12345',
  adminName: process.env.ADMIN_NAME ?? 'Match Admin',
  redisUrl: process.env.REDIS_URL ?? '',
  llmProvider: provider,
  llmApiKey: process.env.LLM_API_KEY ?? process.env[preset.keyName] ?? '',
  llmModel: process.env.LLM_MODEL ?? process.env.GROQ_MODEL ?? preset.model,
  llmBaseUrl: process.env.LLM_BASE_URL ?? process.env.GROQ_BASE_URL ?? preset.baseUrl,
  llmTimeoutMs: num(process.env.LLM_TIMEOUT_MS, 2000),
  // Commentary is written after the ball has already gone out, so it can wait
  // longer than a call a fan is sitting in front of.
  commentaryTimeoutMs: num(process.env.COMMENTARY_TIMEOUT_MS, 12000),
  // How often the batch of balls still without a model line is sent, and how
  // many balls go in one call. One call per cycle, whatever the ball rate.
  commentaryBatchMs: num(process.env.COMMENTARY_BATCH_MS, 12000),
  commentaryBatchSize: num(process.env.COMMENTARY_BATCH_SIZE, 12),
  demoMatchId: process.env.DEMO_MATCH_ID ?? 'demo',
  ballIntervalMs: num(process.env.BALL_INTERVAL_MS, 2500),
  oversPerInnings: num(process.env.OVERS_PER_INNINGS, 20),
  simulatorEnabled: (process.env.SIMULATOR_ENABLED ?? 'true') !== 'false',
  corsOrigin: process.env.CORS_ORIGIN ?? '*',
  vapidPublicKey: process.env.VAPID_PUBLIC_KEY ?? '',
  vapidPrivateKey: process.env.VAPID_PRIVATE_KEY ?? '',
  vapidSubject: process.env.VAPID_SUBJECT ?? 'mailto:alerts@krikbuzz.local',
  instanceId: process.env.INSTANCE_ID ?? `inst-${Math.random().toString(36).slice(2, 8)}`,
} as const;

export type Env = typeof env;

export const DEV_JWT_SECRET = 'dev-only-secret-change-me';

/**
 * Admin passwords nobody may run in production: the one `.env.example` ships
 * with and the one the code falls back to. Both are published in this
 * repository, and the admin account can pause the match and read the metrics.
 */
export const PUBLISHED_ADMIN_PASSWORDS = ['change-this-admin-password', 'admin12345'] as const;

function isPublishedAdminPassword(value: string | undefined): boolean {
  return PUBLISHED_ADMIN_PASSWORDS.includes((value ?? '') as (typeof PUBLISHED_ADMIN_PASSWORDS)[number]);
}

/**
 * Refuses to start a production instance with development defaults.
 *
 * A missing database URL or a default signing secret in production is worse
 * than not starting: the first would quietly write to a local database that is
 * not there, and the second would accept tokens anyone could mint. Development
 * keeps its defaults so `npm run dev` needs no setup.
 */
export function assertProductionConfig(): string[] {
  if (env.nodeEnv !== 'production') return [];

  const problems: string[] = [];
  if (!process.env.MONGODB_URI) {
    problems.push('MONGODB_URI is not set. Point it at your MongoDB connection string.');
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET === DEV_JWT_SECRET) {
    problems.push('JWT_SECRET is missing or still the development default. Set a long random string.');
  }
  if (env.corsOrigin === '*') {
    problems.push('CORS_ORIGIN is "*". Set it to the web client origin, comma separated if several.');
  }
  if (!process.env.ADMIN_PASSWORD) {
    problems.push(
      'ADMIN_PASSWORD is not set. The admin account can pause the match and read the metrics; set a password only you know.',
    );
  } else if (isPublishedAdminPassword(process.env.ADMIN_PASSWORD)) {
    problems.push(
      'ADMIN_PASSWORD is still the example value, which is published in this repository. Set a password only you know.',
    );
  }
  return problems;
}

/**
 * Things worth saying out loud on a development machine but not worth refusing
 * to start over. Kept here, next to the production check, so the two rules
 * cannot drift apart; `src/index.ts` is what prints them.
 */
export function developmentConfigWarnings(): string[] {
  if (env.nodeEnv === 'production') return [];

  const warnings: string[] = [];
  if (isPublishedAdminPassword(env.adminPassword)) {
    warnings.push(
      `ADMIN_PASSWORD is the example value, so anyone who has read this repository can sign in as ${env.adminEmail} and pause the match. Fine on this machine, refused in production.`,
    );
  }
  return warnings;
}
