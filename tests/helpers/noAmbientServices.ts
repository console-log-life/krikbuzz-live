/**
 * The suite describes the code, not the machine it runs on.
 *
 * `env.ts` reads a developer's `.env`, so a `REDIS_URL` left in it would put every
 * test behind the multi-instance path: readiness would report a Redis check the
 * single-instance tests assert is absent, and the rate limiters would use shared
 * windows instead of in-process ones. The Redis path has its own tests, which set
 * the variable themselves.
 *
 * Two details matter. This file has no imports on purpose: `setupFiles` run in
 * order, and the entries after it import `env.ts`, which reads these values once at
 * import time. And the value is emptied rather than deleted, because `env.ts` calls
 * `dotenv.config()`, which would put a deleted key straight back from the file —
 * it only leaves alone a key that is already present.
 */
process.env['REDIS_URL'] = '';
