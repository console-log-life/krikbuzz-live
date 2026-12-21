import dotenv from 'dotenv';

dotenv.config();

function num(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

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
  groqApiKey: process.env.GROQ_API_KEY ?? '',
  groqModel: process.env.GROQ_MODEL ?? 'llama-3.3-70b-versatile',
  groqBaseUrl: process.env.GROQ_BASE_URL ?? 'https://api.groq.com/openai/v1',
  llmTimeoutMs: num(process.env.LLM_TIMEOUT_MS, 2000),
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
