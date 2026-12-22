/**
 * Builds the web client for the end-to-end tests.
 *
 * `NEXT_PUBLIC_*` values are compiled into the bundle, so a client built for
 * localhost:4000 will keep talking to localhost:4000 whatever the test runner
 * puts in the environment. The e2e server runs on its own port, so the client
 * has to be built for that port - which is all this script does, portably
 * enough to run the same way on Windows and in CI.
 *
 *   node scripts/buildE2eWeb.mjs
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const API_PORT = process.env.E2E_API_PORT ?? '4100';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const child = spawn('npm', ['run', 'build'], {
  cwd: join(root, 'web'),
  stdio: 'inherit',
  shell: true,
  env: {
    ...process.env,
    NEXT_PUBLIC_API_URL: `http://127.0.0.1:${API_PORT}`,
    NEXT_PUBLIC_WS_URL: `ws://127.0.0.1:${API_PORT}/ws`,
  },
});

child.on('exit', (code) => process.exit(code ?? 1));
