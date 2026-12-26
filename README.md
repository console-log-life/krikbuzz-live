# Krikbuzz Live

[![CI](https://github.com/console-log-life/krikbuzz-live/actions/workflows/ci.yml/badge.svg)](https://github.com/console-log-life/krikbuzz-live/actions/workflows/ci.yml)

**A live T20 match centre.** A simulator bowls a ball every 2.5 seconds; each delivery is stored with a strictly increasing `seq` and pushed to every connected fan over a WebSocket.
**Nothing is lost and nothing arrives twice.** A fan who reconnects with `?since=<seq>` gets exactly the balls they missed, in order, and then a plain-English recap of the gap.
**Every number is grounded.** Predictions, chat, Crowd Pulse and “Ask the match” all run off the stored balls — the AI only phrases facts that code computed, and is checked afterwards.

- **Server** — Node 22+, TypeScript, Express, raw WebSockets (`ws`), MongoDB, optional Redis
- **Web** — Next.js App Router, TypeScript, Tailwind, mobile first
- **Tests** — Vitest and Supertest, 336 tests, plus a WebSocket load-test script
- **Architecture** — diagram, data model, flows and limits in [ARCHITECTURE.md](ARCHITECTURE.md)

On top of the brief it also carries a live win probability with turning points, a
"Kya chhoota?" recap for fans who reconnect, commentary in English, Hindi and
Hinglish, a Data Saver mode that cuts the feed by about 68%, a Crowd Pulse the whole
ground can tap, and private prediction leagues. See
[Beyond the brief](#beyond-the-brief).

## Live links

| What | URL |
| --- | --- |
| Web client | <https://krikbuzz-live-aj.vercel.app> |
| API | <https://krikbuzz-live-fjrv.onrender.com> |
| WebSocket | `wss://krikbuzz-live-fjrv.onrender.com/ws?matchId=demo&since=0` |
| Health | <https://krikbuzz-live-fjrv.onrender.com/api/health> |
| Readiness | <https://krikbuzz-live-fjrv.onrender.com/api/ready> |

## Test logins

For the live link. Both work on a local run too, where the admin password is
whatever your `.env` says.

| Role | Email | Password |
| --- | --- | --- |
| Fan | `fan@krikbuzz.test` | `Fantest@12` |
| Admin | `admin@krikbuzz.local` | `admin@2712` |

The admin sees simulator controls on the match page and an operations page at
`/admin`: **pause** the match and the feed stops for every fan at once, **resume**
and it picks up where it left off — the quickest proof that the fan-out is real and
not a per-browser animation. Fans get `403` from the same endpoint.

## Feature status

Honest status against the brief. "Tested locally" means exactly that: verified by
tests or by hand on a local run, but not re-checked against the live link.

| # | Requirement | Status | What was actually verified |
| --- | --- | --- | --- |
| M1 | Auth, roles, ball simulator | **Done** | Signup defaults to `fan`; the admin is seeded from `ADMIN_EMAIL`/`ADMIN_PASSWORD`; roles are checked in server middleware, never only in the UI. The simulator bowls every 2.5 s and starts a fresh cycle under the same id with `seq` still climbing. On the live link: fan login `200`, `POST /simulate` without a token `401`. |
| M2 | Live feed and data model | **Done** | `seq` from an atomic `$inc` on `counters`, unique index on `(matchId, seq)`; the scoreboard is pure functions over `balls`, covered by 20 unit tests (wides, no-balls, byes, wickets, over rollover, run rate). Live `GET /balls?since=` returns a contiguous run. |
| M3 | Realtime hub and reconnect replay | **Done** | A live socket received `hello`, `ball`, `commentary`, `win_probability`, `over_end`, `leaderboard`, `synced`. `tests/replay.test.ts` disconnects, misses balls and reconnects with `since`, asserting the combined stream has no gaps and no duplicates. |
| G1 | Two instances behind Redis | **Done**, tested locally | Two instances (`:4501` leader, `:4502` fan-out only) delivered balls 25–32 identically and in order to clients on both, a chat message posted to either reached both, and the rate-limit window was shared. The live link runs a single instance with no `REDIS_URL`. |
| M4 | Predictions: lock, scoring, leaderboard | **Done**, tested locally | The over locks on its first ball (`409 over_locked`), one prediction per fan per over by unique index (`409 prediction_exists`), 10 points exact / 3 adjacent / 0 otherwise, idempotent through `scoredAt`. `tests/predictions.live.test.ts` drives one fan from the POST to the pushed `leaderboard`. |
| M5 | Fan chat: rate limit and moderation | **Done**, tested locally | Five messages pass, the sixth is `429` with `retryAfterMs`, and the fan is allowed again once the window passes — a real-clock test, not a mocked one. Abusive text is `422`, never stored and never broadcast, with an English/Hindi/Hinglish keyword filter when the model is unavailable. Not exercised on the live link, to avoid writing into it. |
| M6a | AI commentary, one per ball, non-blocking | **Done** | The template line goes out with the ball; a batched model call every 12 s then replaces it in place. **46 of the last 50 balls on the live link carry a model-written line**; locally the same, at 4.8 provider calls a minute with 0 guardrail rejections. |
| M6b | Ask the match: tools and guardrail | **Done** | Verified on the live link: *"What is the score?"* → `source: llm`, `tool: current_score`, *"Konkan Kings are 92 for 3 after 14.4 overs."*; *"Who will win the World Cup?"* → the refusal. Twelve stat tools, a number guardrail, and keyword routing when the model is away. |
| G2 | Innings summary with three highlights | **Done** | Caught on the live socket at an innings end: `source: llm` with exactly three grounded highlights — *"Konkan Kings scored 144 runs for 5 wickets in 20.0 overs"*, the top scorer, and the joint best bowlers. |
| M7 | Web client quality | **Done** | Login/signup, match list and match centre with a sticky scoreboard, ball feed, prediction card with its locked state, leaderboard, chat and Ask. The client keeps `lastSeq`, reconnects with exponential backoff and dedupes by `seq`. Loading, empty and error states throughout; Lighthouse accessibility **100**; 14 Playwright tests in a real browser. |
| Bonus | Wicket alerts over Web Push | **Done**, tested locally | `GET /api/push/key` reports `enabled: true` on the live link, so VAPID is configured there, but the notification itself was only exercised locally (14 tests). Permission is asked inside the click, never on load, and a retired endpoint is deleted rather than retried. |
| Bonus | Offline PWA scorecard | **Done**, tested locally | A manifest and service worker keep the app shell and the last scorecard readable offline, shown as stale rather than as an error. Not re-checked on the live link. |
| Bonus | Voice "Ask the match" | **Done**, tested locally | A spoken question submits itself and the answer is read back; four Playwright tests drive it with the browser speech APIs replaced, since headless Chromium has no microphone. Chrome, Edge and Android Chrome only — the controls are not rendered where the API is missing. |

Nothing in this repository is stubbed to make a check pass. Where a feature degrades
it says so in the data: `source` on every commentary line and answer records whether
the model wrote it or a template did.

## AI usage log

Stated plainly, because the distinction matters.

**AI inside the product, at runtime.** The app calls an LLM over an
OpenAI-compatible `/chat/completions` endpoint for four things: ball commentary,
chat moderation, "Ask the match", and the catch-up recap and innings summary. The
provider is chosen by `LLM_PROVIDER`:

- **Gemini** — `gemini-3.5-flash-lite`, what the live link runs.
- **Groq** — `qwen/qwen3.8-27b`, the alternative, switched by two environment variables and no code change.
- **No key at all** — every feature falls back to a template or a local filter and keeps working; this is a supported mode, not a failure, and `npm test` runs in it.

The model never queries the database, never sees anything but the facts code
computed for it, and its wording is discarded whenever it states a number those
facts do not contain. See
[How the AI is kept from inventing statistics](#how-the-ai-is-kept-from-inventing-statistics).

**AI used while building this.** An AI coding assistant was used throughout:
scaffolding and implementation, writing tests, debugging failures, reviewing the
repository against the brief, and drafting this documentation. It was used as a
fast pair of hands, not as an oracle — every line it produced was read before being
committed, and nothing was accepted on the grounds that it looked plausible.

**How that output was checked.** Four habits, all of them visible in the repository:

1. **Tests first and tests after** — 336 unit and integration tests across 23 files and 14 Playwright tests in a real browser, all passing, none skipped. Tests describe the code, not the machine: `tests/helpers/noNetwork.ts` points every suite at a dead provider endpoint and `tests/helpers/noAmbientServices.ts` ignores a `REDIS_URL` left in a developer's `.env`, so the same suite passes on any machine.
2. **Contract checks against a running server** — every endpoint in the brief hit in turn and compared to the specified shape, status codes and auth rules (17/17), rather than trusting that the code reads correctly.
3. **Live checks** — the load test, the two-instance Redis run, the batch-commentary measurement and the deployed endpoints were each run and the numbers written down as measured, including the ones that were worse than hoped.
4. **Audits that were allowed to fail** — a pre-submission review of this repository found that the configured model was returning 404 and that the published example admin password still worked; both were fixed, and the production config now refuses to start on either. The numbers in this README are the ones those runs produced, not estimates.

## What it looks like

Taken from the running app by `npm run shots`, not drawn: the same Playwright setup
as the tests, at 390 px and 1280 px ([`e2e/screenshots.spec.ts`](e2e/screenshots.spec.ts)).

| The match centre, mobile | Crowd Pulse and the ball feed | Data Saver on |
| --- | --- | --- |
| ![The match centre on a phone](docs/screenshots/mobile-match.png) | ![Crowd Pulse and the ball-by-ball feed](docs/screenshots/mobile-pulse.png) | ![Data Saver, with the bytes saved](docs/screenshots/mobile-data-saver.png) |

| Chat and Ask the match | The match centre, desktop | The operations page |
| --- | --- | --- |
| ![Fan chat and a grounded answer](docs/screenshots/mobile-chat-ask.png) | ![The match centre on a laptop](docs/screenshots/desktop-match.png) | ![The admin operations page](docs/screenshots/desktop-admin.png) |

## How to evaluate in 5 minutes

Open the web client and go to **`/match/demo`** — the match is already running, a ball
every 2.5 seconds. Locally that is `npm run demo`, which brings up the databases, the
API and the client and fills the match with a few fans, then
`http://localhost:3000/match/demo` ([the longer way](#running-it-locally)).

1. **Watch a ball land.** The score, the ball feed, the commentary and the
   win-probability worm all move on their own. No refresh button anywhere.
2. **Break the connection.** Switch Wi-Fi off for ten seconds, or go offline in
   devtools. The header shows *Reconnecting*, then every missed ball arrives in order
   and a **“Kya chhoota?”** recap of exactly that gap appears. Nothing is skipped and
   nothing repeats — this is the piece worth looking at closely
   ([how it works](docs/WALKTHROUGH.md#1-how-a-reconnecting-fan-gets-the-balls-they-missed)).
3. **Sign in as the admin.** *Sign in* → `ADMIN_EMAIL` / `ADMIN_PASSWORD` (locally
   `admin@krikbuzz.local` and the password in your `.env`; for the live link see
   [Test logins](#test-logins)). Simulator controls appear
   on the match page: **Bowl one ball**, **Pause**, **Resume** — pause it and the feed
   stops for everyone, which is the quickest proof the fan-out is real.
4. **Call the over.** Pick a runs bucket for the next over; it locks on that over's
   first ball and scores when the over ends. The leaderboard updates itself.
5. **Tap a reaction** under the latest ball. The noise meter moves within a second.
   Tap a different emoji — the count *moves*, it does not double.
6. **Ask the match.** “Who is the top scorer?” is answered from the stored balls.
   “Who will win the World Cup?” is refused, on purpose. In Chrome or Edge, press
   **Voice** and say it instead: the question submits itself and the answer is read
   back.
7. **Turn on Data Saver** in the header and watch the “Data saved this match” line.
   Same feed, about 68% fewer bytes.
8. **Check the plumbing.** `GET /api/health` → `{"status":"ok"}`;
   `GET /api/ready` → the Mongo (and Redis) checks the platform uses. `npm test` runs
   **336 tests** in about a minute, and `npm run e2e` another fourteen in a real browser.

For the reasoning behind each feature, the exact files and the scaling answers, see
**[docs/WALKTHROUGH.md](docs/WALKTHROUGH.md)**. For the data model, the main flows
and where it gives way under load, see **[ARCHITECTURE.md](ARCHITECTURE.md)**.

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    W["Next.js match centre<br/>keeps lastSeq, reconnects with backoff"]
  end

  subgraph Server["Server process (API + WebSocket in one)"]
    API["Express REST API"]
    HUB["WebSocket hub<br/>Map&lt;matchId, Set&lt;socket&gt;&gt;"]
    SIM["Ball simulator<br/>one delivery every 2.5s"]
    WP["Win probability<br/>pure table + logistic"]
    CQ["Commentary queue<br/>en · hi · hinglish<br/>runs after the broadcast"]
    RC["Catch-up recap<br/>after replay, per socket"]
    CP["Crowd Pulse<br/>counts taps, one message a second"]
    LG["League boards<br/>after each over is scored"]
    BUS["Event bus"]
  end

  subgraph Data
    MONGO[("MongoDB<br/>users · matches · balls · predictions · chat<br/>commentary · counters · win_probabilities<br/>reactions · leagues")]
    REDIS[("Redis (optional)<br/>pub/sub · simulator lock · reaction counts")]
  end

  LLM["Groq<br/>commentary · moderation · Ask · summaries"]

  W -- "REST: auth, balls, predictions, chat, ask<br/>win-probability, turning-points, catchup<br/>react, pulse, leagues" --> API
  W <-- "WS /ws?matchId&since&lang&mode&token<br/>ball · commentary · win_probability · catchup · pulse<br/>chat · leaderboard · league_leaderboard · over_end<br/>innings_summary · data_usage" --> HUB
  SIM -- "1. atomic seq, 2. store ball" --> MONGO
  SIM -- "3. publish" --> BUS
  BUS --> HUB
  BUS <--> REDIS
  SIM -- "4. reading, after the broadcast" --> WP
  WP --> BUS
  WP --> MONGO
  SIM -- "5. queue, never blocking" --> CQ
  CQ --> LLM
  CQ --> MONGO
  CQ --> BUS
  HUB -- "six or more balls replayed" --> RC
  RC --> LLM
  RC --> HUB
  API -- "one tap, counted not broadcast" --> CP
  CP -- "at most 1/s a match" --> HUB
  CP --> REDIS
  CP --> MONGO
  SIM -- "7. after the over is scored" --> LG
  LG --> MONGO
  LG -- "addressed to members" --> BUS
  API --> MONGO
  API -- "tool output only" --> LLM
  HUB -- "replay on connect" --> MONGO
```

A deployment-level view of the same system — Vercel, Render, Atlas, Redis and the
provider — together with the collections, their indexes and the main flows, is in
[ARCHITECTURE.md](ARCHITECTURE.md).

The simulator never waits on anything slow. It assigns a sequence number with an
atomic `$inc`, stores the ball, broadcasts it, and only then works out the win
probability and queues the commentary. The catch-up recap is built after the replay
and the buffered flush, so it can never sit between a ball and the fan.

## Design decisions and trade-offs

**Raw `ws`, not Socket.IO.** The whole contract is one JSON frame per ball with an
integer `seq`, and catch-up is a query parameter — none of which needs rooms,
acknowledgements or a fallback transport. `ws` also lets the hub encode a ball
*once* and hand the same buffer to every socket, which is most of the fan-out cost
([measured below](#where-it-actually-breaks)). The trade-off is that reconnect
back-off, heartbeats and per-socket backpressure are mine to write; they are about
120 lines in `src/ws/` and `web/lib/useMatchSocket.ts`.

**MongoDB.** A ball is a self-contained document that is written once and never
updated, which is the shape Mongo is best at, and `{ matchId, cycle, seq }` with a
unique index gives both the ordering and the duplicate protection for free. Postgres
would have given stronger guarantees across collections, but nothing here needs a
multi-row transaction, and the scoreboard is a fold over the balls rather than a
join.

**`seq` plus replay, not acknowledgements.** Acks cost a round trip per ball per fan
and still need a buffer for the fan who vanished mid-ack. A monotonic `seq` moves the
bookkeeping to the client — it remembers the last one it saw and asks for
`?since=<seq>`, and the server answers from the balls it has already stored. Recovery
is then the same code path as a cold load, so there is one thing to get right instead
of two. The cost is that a fan who is offline for an hour replays an hour of balls;
the replay is capped and the client buffers live frames while it catches up.

**Tools and a number check for the AI, not a prompt.** Every AI feature is given
figures that code computed — the scoreboard, the fall of wickets, the turning
points — and is asked only to phrase them. Then `guardrail.ts` pulls every number out
of the answer and refuses it if the number is not in the facts it was given, so a
hallucinated strike rate becomes a template answer rather than a wrong one. The
trade-off is range: anything outside the supplied facts is refused, which is why
"who will win the World Cup?" gets a polite no.

**Redis is optional, not assumed.** One process needs no broker, so the default
development path has one fewer thing to install; with `REDIS_URL` set, the same code
fans out across instances, holds the simulator lock, counts reactions and shares the
rate limits. Keeping both paths alive costs a branch in four services and a second
set of tests.

**At 10× (about 3,000 fans a match) I would change almost nothing.** That is one
process on the hardware I measured on — 12% of a core, 142 MB, 69 ms p95 — so the
work would be operational: two instances behind a load balancer with Redis already
wired in, the metrics endpoint scraped rather than eyeballed, and MongoDB on a
managed replica set.

**At 100× (about 30,000 fans) the shape changes.** Fan-out leaves the API process:
balls go to a small pool of socket gateways that hold nothing but connections and the
last few overs, the gateways get the ball from Redis (or NATS) rather than from the
database, and replay is served from a per-match ring in memory with Mongo as the cold
path. Commentary and win probability move onto a worker so a slow model can never sit
in front of a ball, and the client's `since` becomes a cheap cursor into the ring
rather than a database query. The piece I would not change is the contract: `seq`
plus `?since=` is what makes any of that safe to re-shard.

## Running it locally

One command, if Docker is running:

```bash
npm install
npm run demo
```

`npm run demo` brings up Mongo and Redis with Docker (skipping either one that is
already listening), starts the API, waits until the simulator is actually bowling,
fills the match with four fans — predictions on an upcoming over, chat messages,
reactions and a private league — then starts the web client and prints the URLs and
the logins. Ctrl-C stops the API and the web client; `docker compose down` puts the
containers away. It writes a `.env` with a fresh `JWT_SECRET` the first time, and
never touches one that already exists.

Or the three steps by hand:

```bash
# 1. MongoDB (and Redis, if you want to try two instances)
docker compose up -d

# 2. Server
cp .env.example .env          # edit JWT_SECRET and ADMIN_PASSWORD
npm install
npm run dev                   # http://localhost:4000

# 3. Web client, in a second terminal
cd web
cp .env.example .env.local
npm install
npm run dev                   # http://localhost:3000
```

The demo match is created on startup and the simulator begins immediately, so
`http://localhost:3000/match/demo` is live within a few seconds. The admin account
is seeded from `ADMIN_EMAIL` / `ADMIN_PASSWORD`; sign in with it to get the
simulator controls on the match page.

```bash
npm test                      # the whole suite, on an in-memory MongoDB
npm run typecheck
npm run loadtest -- --url ws://localhost:4000/ws --clients 50 --duration 60
npm run llm:check             # one real call per AI feature; needs the provider's key, never part of npm test
                              # run it with the server stopped: both share one per-minute allowance
npm run ramp -- --steps 50,500,1000,2000,3000 --admin admin@krikbuzz.local --password <pass>
```

### Environment

Server (`.env`, see `.env.example` for the full list):

| Variable | Default | Notes |
| --- | --- | --- |
| `PORT` | `4000` | API and WebSocket share it |
| `MONGODB_URI` | `mongodb://127.0.0.1:27017/krikbuzz` | required |
| `JWT_SECRET` | dev value | set a long random string in production |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | `admin@krikbuzz.local` | seeded on startup; production refuses to start on the example password |
| `BALL_INTERVAL_MS` | `2500` | at least one ball every 3 seconds |
| `OVERS_PER_INNINGS` | `20` | |
| `JWT_EXPIRES_IN` | `7d` | token lifetime |
| `CORS_ORIGIN` | `*` | set to the web client's URL in production; `*` is refused there |
| `REDIS_URL` | empty | optional; pub/sub, the simulator lock, reaction counts and shared rate limits |
| `LLM_PROVIDER` | `groq` | `groq`, `gemini` or `openrouter`; all three use the same OpenAI-compatible endpoint |
| `GROQ_API_KEY` / `GEMINI_API_KEY` / `OPENROUTER_API_KEY` | empty | the key for the provider you picked; every AI feature falls back to a template without one |
| `LLM_MODEL` | per provider | `qwen/qwen3.8-27b`, `gemini-2.5-flash`, `meta-llama/llama-3.3-70b-instruct`. Must be a model your key can reach, and the listing is not proof — a retired model still appears in `GET /models` but answers `404` on a real call. Leave unset for the provider's default; an empty value is *not* unset |
| `LLM_BASE_URL` | per provider | any other OpenAI-compatible endpoint |
| `LLM_TIMEOUT_MS` | `2000` | budget for a call a fan is waiting on; after this, the fallback is used. Gemini Flash Lite needs about `8000` — Groq answers inside 2 s, Gemini often does not |
| `COMMENTARY_TIMEOUT_MS` | `12000` | commentary is written after the ball has gone out, so it may wait longer |
| `COMMENTARY_BATCH_MS` | `12000` | how often one call writes the model lines for the balls that lack one; `0` keeps commentary on templates |
| `COMMENTARY_BATCH_SIZE` | `12` | most balls in one of those calls |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | empty | optional; wicket push alerts. `npx web-push generate-vapid-keys` |
| `VAPID_SUBJECT` | `mailto:alerts@krikbuzz.local` | contact address sent with each push |

Web (`web/.env.local`): `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_WS_URL`.

## API

All errors share one shape: `{ "error": { "code": "...", "message": "..." } }`.

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| GET | `/api/health` | — | `{ "status": "ok" }` |
| POST | `/api/auth/signup` | — | `201`, duplicate email `409` |
| POST | `/api/auth/login` | — | `200`, bad credentials `401` |
| GET | `/api/auth/me` | bearer | the current user |
| GET | `/api/matches` | — | every match |
| GET | `/api/matches/:id` | — | one match |
| GET | `/api/matches/:id/state` | — | scoreboard, batters, bowlers, `lastSeq` |
| GET | `/api/matches/:id/balls?since=<seq>` | — | `{ "balls": [...] }`, seq ascending |
| GET | `/api/matches/:id/balls?latest=1&limit=30` | — | the *last* 30 balls, still ascending: what a page that has just opened asks for |
| GET | `/api/matches/:id/commentary?since=<seq>&lang=` | — | stored lines; `lang` is `en` (default), `hi` or `hinglish` |
| GET | `/api/matches/:id/win-probability?since=<seq>` | — | `{ "series": [...] }`, one reading per ball |
| GET | `/api/matches/:id/turning-points` | — | the three largest swings, biggest first |
| GET | `/api/matches/:id/catchup?since=<seq>` | — | the recap for a gap, or `{ "recap": null }` under six balls |
| POST | `/api/matches/:id/react` | bearer | one tap: `400` off-list emoji, `409 reaction_window_closed`, `429` |
| GET | `/api/matches/:id/pulse?seq=` | — | counts, top reactions and the noise reading for one ball |
| POST | `/api/leagues` | bearer | `201 {league}` with a six-character join code |
| POST | `/api/leagues/join` | bearer | `404` unknown code, `409 already_member`, `409 league_full` |
| GET | `/api/leagues` | bearer | the caller's leagues |
| GET | `/api/leagues/:id` | member | the league and its members, `403` for anyone else |
| GET | `/api/leagues/:id/leaderboard?matchId=` | member | that league's standings |
| PATCH | `/api/leagues/:id` | owner | rename, `403` for a member |
| DELETE | `/api/leagues/:id/members/me` | bearer | leave |
| DELETE | `/api/leagues/:id/members/:userId` | owner | remove a member |
| POST | `/api/matches/:id/predictions` | bearer | `409 over_locked`, `409 prediction_exists` |
| GET | `/api/matches/:id/predictions` | bearer | the caller's own calls |
| GET | `/api/matches/:id/leaderboard` | — | points per fan |
| GET | `/api/matches/:id/chat` | — | recent messages |
| POST | `/api/matches/:id/chat` | bearer | `429` rate limited, `422` moderated |
| POST | `/api/matches/:id/ask` | bearer | `{ "answer": "..." }` |
| POST | `/api/matches/:id/simulate` | admin | `401` without a token, `403` for a fan |

`POST /api/matches/:id/simulate` takes `{ "action": "start" | "pause" | "reset" | "speed",
"intervalMs": 1200 }`. `reset` starts a new match under the same id without resetting
the ball counter.

### WebSocket

`GET /ws?matchId=demo&since=<seq>&lang=en&mode=full&token=<jwt>`

`lang`, `mode` and `token` are all optional. `lang` is `en` (default), `hi` or
`hinglish` and picks the language of the `commentary` messages that socket receives;
`mode=lite` turns on Data Saver; `token` only lets the server address messages meant
for one fan, such as a private league's standings, and a socket without one is never
refused. A socket that leaves all three out behaves exactly as it always did. A
client that would rather keep its token out of the URL can send
`{"type":"auth","token":"…"}` once the socket is open instead.

| Message | Carries |
| --- | --- |
| `ball` | `seq` (the feed position) and the full ball |
| `commentary` | `ballSeq`, `text`, `source`, `lang`, `notable` |
| `win_probability` | the `seq` of the ball it describes, and both sides' chances |
| `catchup` | the "Kya chhoota?" recap, to one socket after a long replay |
| `pulse` | the crowd's reactions to the latest ball and the noise reading, at most once a second |
| `league_leaderboard` | one private league's standings, to its connected members only |
| `chat` | the stored message |
| `leaderboard` | the full board, pushed after each over |
| `over_end` | runs in the over and the bucket it fell into |
| `innings_summary` | exactly three highlights |
| `data_usage` | bytes sent and saved, to Data Saver sockets only |
| `hello`, `synced`, `pong`, `error` | connection bookkeeping |

Only `ball` messages advance the feed position. `win_probability` carries the `seq`
of the delivery it describes — a reading about that ball, not a new position — and
`commentary` uses `ballSeq` for the same reason, so a client tracks its place in the
feed from `ball` alone and never mistakes another message for progress.

## Data model

`balls` is the source of truth. Each document holds `matchId`, `seq`, `cycle`,
`innings`, `over` (zero-based, matching the display: the ball shown as `12.3` has
`over: 12`), `ballInOver`, `isLegal`, `runsBat`, `extras`, `wicket`, the three
player names, the teams, a timestamp, and the team score after the ball. There is a
unique index on `(matchId, seq)` and another on `(matchId, userId, innings, over)`
for predictions.

That prediction index deliberately leaves out `cycle`, as the contract specifies,
which means a fan could not call over 3 twice under the same match id. Since the
demo match restarts for ever under the id `demo`, each new cycle clears the previous
game's predictions, so every match is a fresh contest and the leaderboard always
describes the game on screen.

`reactions` holds one document per ball, written once that ball leaves the
three-ball reaction window and its counts can no longer change; while a ball is open
its counts live in memory, or in Redis when `REDIS_URL` is set. `leagues` holds a
name, a unique join code, an owner and a member list — and nothing else, because a
league's points are always read from `predictions`.

Chat and question rate limits are kept in process memory rather than in Redis. That
is correct for one instance, and for several behind a load balancer with sticky
sessions; see `src/services/rateLimiter.ts` for what a shared window would take.

Scoring itself lives in pure functions in `src/core/scoreboard.ts`: `applyBall(state, ball)`
returns a new state and never mutates its input. Wides and no-balls are not legal
balls and do not advance the over; byes and leg-byes are team runs but never batter
runs and are not charged to the bowler; overs read as `completedOvers.legalBallsInOver`
and the run rate is `runs / (legalBalls / 6)` to two decimals.

## Test and load-test results

336 tests across 23 files, all passing (`npm test`) — the 146 the brief asks for,
plus 190 for the features beyond it and for the hardening:

| File | Covers |
| --- | --- |
| `scoreboard.test.ts` | wides, no-balls, byes, wickets, over rollover, run rate, strike rotation |
| `predictions.unit.test.ts` | buckets, adjacency, points, runs in an over, tie-breaks |
| `predictions.flow.test.ts` | locking, one call per over, exact/adjacent/none, double-scoring, leaderboard |
| `api.contract.test.ts` | every endpoint: status codes, shapes, auth, admin-only simulate |
| `chat.test.ts` | the 5-per-10s limit including the window reopening after ten seconds, moderation in English and Hinglish, history |
| `hub.test.ts` | buffering, replay, dedupe, per-match isolation, closed sockets |
| `replay.test.ts` | connect, receive, disconnect, reconnect with `since`, no gaps or duplicates |
| `simulator.test.ts` | determinism, over rollover, new batters, innings end, cycles, restart |
| `ai.test.ts` | commentary templates, model fallbacks, moderation fallback, the guardrail, the request a reasoning model is sent |
| `commentaryBatch.test.ts` | one call for every waiting ball, the guardrail on each line, a failed call retried next cycle, the 429 stand-down, and the ball never waiting for the model |
| `predictions.live.test.ts` | the whole journey: three fans predict, a second prediction is refused, the over locks on its first ball, and the leaderboard arrives over the socket with 10 and 3 |
| `guardrail.test.ts` | numbers in an answer checked against the tool output |
| `rateLimiter.test.ts` | the sliding window |
| `winProbability.test.ts` | the resource table, bounds, wickets and boundaries, end-of-match values, turning points |
| `winProbability.api.test.ts` | the series and turning-point endpoints, and the reading stored per ball |
| `catchup.test.ts` | the facts in a gap, the six-ball threshold, the guardrail, the message order |
| `commentaryLang.test.ts` | templates in all three languages, only active languages generated, per-fan delivery |
| `dataSaver.test.ts` | the compact encoding, the round trip, replay in lite mode, the bytes saved |
| `pulse.test.ts` | the noise maths, one tap per fan per ball, the window, the allow-list, the rate limit, one message a second, Data Saver throttling, the ball path under 500 reactions |
| `leagues.test.ts` | codes, create/join/leave, limits, owner powers, non-member 403s, league points matching the main board, the addressed push |
| `push.test.ts` | subscribe and unsubscribe, the feature off without keys, a wicket sending and a dot ball not, expired endpoints removed, the ball path not delayed |
| `hardening.test.ts` | `/api/health` and `/api/ready`, security headers, the CORS allow-list, body-size and JSON errors, no secrets or stack traces, the password rule, the production startup check including the admin password, the development warning, the shutdown message |
| `metrics.test.ts` | `/api/metrics` admin-only and its shape, ball and fan-out counts, moderation blocks, rate-limit rejections, the reset |

Load test, 50 clients for 60 seconds against a local server at the default 2.5 s ball
interval (Node 24.22, Windows 11, MongoDB 7 and the simulator all on the same laptop).
`--mode lite` runs the same test over the Data Saver encoding, which still delivers
`type: "ball"` with an increasing integer `seq` and so is measured identically;
`--react` signs up one fan per client and has every one of them tap a reaction on
every ball. Four runs, same machine, same minute of the match:

| run | p50 | p95 | p99 | max | over 1 s | missed / duplicate / out of order | reactions |
| --- | --- | --- | --- | --- | --- | --- | --- |
| normal | 6 ms | 10 ms | 14 ms | 14 ms | 0 | 0 / 0 / 0 | — |
| Data Saver | 6 ms | 10 ms | 13 ms | 13 ms | 0 | 0 / 0 / 0 | — |
| normal + 50 fans reacting | 42 ms | 102 ms | 129 ms | 137 ms | 0 | 0 / 0 / 0 | 1200 accepted, 0 rejected |
| Data Saver + 50 fans reacting | 32 ms | 83 ms | 111 ms | 128 ms | 0 | 0 / 0 / 0 | 1150 accepted, 0 rejected |

Every run ends `RESULT: pass`. The full output of the first one:

```
mode                   full
clients requested      50
clients connected      50
distinct balls         118
live deliveries        1200
replayed on connect    4700
bytes received         3078600 (61572 a client)
latency p50            6 ms
latency p95            10 ms
latency p99            14 ms
latency max            14 ms
over 1000 ms           0
missed balls           0
duplicate balls        0
out of order           0
socket errors          0
RESULT: pass
```

A tapping crowd costs tens of milliseconds, not seconds: 1,200 reactions in a minute
is 50 authenticated POSTs landing at the same instant as each ball, each re-reading
its account, on the same laptop that is running the database and the simulator. The
fan-out itself is untouched, because reactions never go out one by one — the crowd
is one `pulse` message a second whatever the size of the ground.

To compare the two fairly, 25 clients of each mode were then run at once from the
same `since`, so both saw the same 25 live balls and no replay: 19,527 bytes a
client in normal mode against 6,231 in Data Saver, **68.1% less**, with p95 at 8 ms
and 10 ms and nothing missed, duplicated or out of order in either.

Latency is measured from the ball's own `timestamp` to the moment the client parses
it. Balls replayed from the database on connect are counted separately: they were
bowled before that client existed, so their age is not a measure of delivery speed.

The two-instance path was checked the same way: two servers sharing one Redis, the
first holding the simulator lock and the second running no simulator at all. Clients
connected to the second instance received every ball the first one produced, in
order and without duplicates, at a p50 of 7 ms — which only happens if the Redis
fan-out is doing its job, since that instance bowls nothing itself.

Checked again on 2026-12-25 with the current code: two instances on `:4501` and
`:4502` sharing one Redis, a client on each, joined at the same `seq`. Both received
**balls 25 to 32, identical and in order**, though only `:4501` held the simulator
lock. A chat message posted to `:4501` and another posted to `:4502` **both reached
the clients on both instances**.

The shared rate limits were checked on the same pair: one fan posting chat messages
alternately to the two instances got `201` for messages one to five and **`429
rate_limited` for the sixth**, from the instance that had only seen some of them. Both
instances also answered `/api/ready` with `{"checks":{"mongo":"ok","redis":"ok"}}`.

Note for PowerShell users: `npm run loadtest -- --url ...` loses the arguments,
because PowerShell eats the `--`. Run `npx tsx scripts/loadtest.ts --url ...`
instead.

### Where it actually breaks

Fifty clients prove nothing about a hundred thousand, so `scripts/ramp.ts` holds a
growing crowd against the live match and records both sides at once: what the fans
saw (latency percentiles, missed and out-of-order balls) and what the server was
doing in the same window (`GET /api/metrics` — fan-out time, event-loop lag, CPU,
memory, socket backpressure). The counters are reset at the start of every step, so
each row describes that step.

```bash
npm run ramp -- --url ws://localhost:4000/ws --steps 50,500,1000,2000,3000 \
  --hold 30 --settle 10 --speeds 2500,1000,500,250 \
  --admin admin@krikbuzz.local --password <ADMIN_PASSWORD> --json docs/ramp-after.json
npx tsx scripts/rampChart.ts docs/ramp-before.json docs/ramp-after.json --out docs/ramp.svg
```

**The machine, honestly:** one laptop — Windows 11, Node 24.22, an i5-1235U, **7.7 GB
of RAM with about 1 GB free** — running the clients, the server and MongoDB at the
same time. The raw measurements are in [`docs/ramp-before.json`](docs/ramp-before.json),
[`docs/ramp-after.json`](docs/ramp-after.json) and [`docs/ramp-4000.json`](docs/ramp-4000.json).

![Delivery latency and fan-out time from 50 to 3,000 clients](docs/ramp.svg)

| clients | p50 | p95 | p99 | over 1 s | missed / dup / out of order | fan-out p95 | per socket | loop max | RSS | CPU |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 50 | 7 ms | 22 ms | 25 ms | 0 | 0 / 0 / 0 | 16.6 ms | 331 µs | 33 ms | 56 MB | 2% |
| 500 | 25 ms | 171 ms | 208 ms | 0 | 0 / 0 / 0 | 226.6 ms | 453 µs | 331 ms | 69 MB | 11% |
| 1,000 | 22 ms | 36 ms | 50 ms | 0 | 0 / 0 / 0 | 51.4 ms | 51 µs | 142 ms | 90 MB | 7% |
| 2,000 | 33 ms | 52 ms | 62 ms | 0 | 0 / 0 / 0 | 61.0 ms | 30 µs | 106 ms | 109 MB | 11% |
| 3,000 | 42 ms | 69 ms | 74 ms | 0 | 0 / 0 / 0 | 75.2 ms | 25 µs | 148 ms | 142 MB | 12% |

The per-socket column is the fan-out divided by the sockets in it, and it is the
number that matters: **a socket costs about 25 µs of event loop per ball**. The first
two rows look worse because they are the first balls after a burst of new
connections, on a loop V8 has only run a few dozen times; `--settle 10` smooths them
(50 clients then measures 9 ms p95, 4.7 ms fan-out), but the table above is left as
measured.

**The same crowd, balls arriving faster.** This laptop has no memory for 30,000
sockets, but it can put 30,000 fans' worth of frames a second through the fan-out:
3,000 sockets with a ball every 250 ms is 12,000 frames a second, the same rate as
3,000 × 10 fans at the real 2.5 s interval.

| 3,000 sockets at | p50 | p95 | p99 | over 1 s | fan-out p95 | loop max | CPU (of one core) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 2,500 ms a ball | 42 ms | 66 ms | 73 ms | 0 | 74.8 ms | 138 ms | 10% |
| 1,000 ms a ball | 42 ms | 68 ms | 88 ms | 0 | 86.0 ms | 169 ms | 18% |
| 500 ms a ball | 64 ms | 118 ms | 150 ms | 0 | 143.0 ms | 351 ms | 50% |
| 250 ms a ball | 50 ms | 154 ms | 222 ms | 0 | 108.6 ms | 441 ms | 63% |

**The first step that broke: 4,000 sockets.** Not the CPU — memory. One 30-second
window at 4,000 sockets and a ball every 500 ms produced a **12.5-second event-loop
stall**, p99 4.66 s and **2,093 deliveries over a second**, with the fan-out itself
measured at 5.6 s for a single ball. Two further attempts at 4,000 killed the server
process outright (`FATAL ERROR: Zone Allocation failed - process out of memory`), once
took MongoDB with it, and a repeat could only open 3,369 of the 4,000 sockets from the
same machine. At roughly 30–45 KB of socket and buffer memory a connection, 4,000
sockets is where a laptop with 1 GB free gives up — the test rig and the server are
competing for the same RAM, which is itself the finding: **one process on one small
machine runs out of memory long before it runs out of CPU.**

Through every one of those steps, including the stall, **nothing was missed,
duplicated or delivered out of order**. The feed degrades by being late, never by
being wrong — which is the whole point of `seq` and `lastSentSeq`.

### What the measurements changed

Two fixes came out of this, both in `src/ws/hub.ts`:

1. **Encode each message once, not once a socket.** `ws` turns a string argument into
   UTF-8 bytes on every `send`, so a ball going to 3,000 sockets was encoded 3,000
   times. The hub now builds one `Frame` per output format and hands the same buffer
   to every socket as a text frame, so the wire format is unchanged. Measured on its
   own: 3,000 encodes of a 449-byte ball cost **1.84 ms**, against 0.0006 ms for one —
   so the change gives back about 1.8 ms of event loop a ball at 3,000 sockets.
2. **Drop a socket that has stopped reading.** Above `SLOW_SOCKET_BYTES` (512 KB of
   unwritten data, roughly a thousand balls) the socket is closed with 1013 rather
   than queued for. Skipping a ball while delivering the next one would leave a silent
   gap; a reconnect replays from its own `since`, so the contract holds. Counted as
   `backpressureSkips` and `slowSocketsClosed` on `/api/metrics`, and covered by two
   tests in `hub.test.ts`.

Before and after, same ladder and same machine, the honest version:

| clients | p95 before | p95 after | fan-out p95 before | fan-out p95 after | per socket |
| --- | --- | --- | --- | --- | --- |
| 1,000 | 36 ms | 36 ms | 37.9 ms | 51.4 ms | 38 → 51 µs |
| 2,000 | 57 ms | 52 ms | 70.6 ms | 61.0 ms | 35 → 30 µs |
| 3,000 | 117 ms | 69 ms | 139.0 ms | 75.2 ms | 46 → 25 µs |

The trend is real at the top of the ladder and noise at the bottom: on a laptop with
1 GB free, run-to-run variance at 1,000 sockets is tens of milliseconds, which is
larger than the 1.8 ms the encoding change saves. Said plainly: **the fix is correct
and cheap, but it is a small part of the cost.** The rest — about 25 µs a socket — is
`ws` building a frame and the kernel taking one write per socket, and that is the
floor for a single process. It is why the answer at 100,000 fans is more processes
rather than a cleverer loop, and the Redis fan-out that makes that possible is
already in the repo.

## Beyond the brief

Six features were added on top of the assignment. None of them changes an existing
endpoint, the `ball` message or its `seq`, and none of them runs before a ball is
broadcast: every one is either a pure calculation after the fact or opt-in through a
new endpoint, a new query parameter or a new message type.

**Live win probability and turning points.** `src/core/winProbability.ts` is a pure,
deterministic model — no model call anywhere near it. A hand-built resource table in
the spirit of DLS says how much batting resource is left for a given number of overs
and wickets; the runs that resource is worth are compared with the runs still needed
and mapped through a logistic curve whose width narrows as the chase shortens, so one
dot ball matters more in the last over than in the sixth. In the first innings the
projected total is compared with a fixed par of 165. The reading is clamped to 1–99%
until the result is settled and only then goes to 0 or 100. It is cheap enough to sit
on the ball path without being noticed — **0.13 microseconds a ball**, measured over
200,000 calls, and 18 microseconds to pick the three turning points out of a whole
240-ball match — but it still runs after the broadcast and is stored without being
awaited. The worm chart, the two bars and the turning-point list are on the match
page, each linking to its ball in the feed.

**"Kya chhoota?" catch-up recap.** When a reconnecting fan's replay covers **six balls
or more**, the server builds a recap of exactly that gap: balls, runs, wickets with who
and how, boundaries, the top scorer in the gap, the bowler who took the most, and the
swing in win probability. Every one of those facts is computed in code from the stored
balls, never asked of a model. A template recap is always produced; the model is given
only those facts and at most two seconds to rewrite them, and its answer is accepted
only if every number in it appears in the facts — otherwise the template goes out. It
is sent on that one socket, after the replay and after the buffered balls have been
flushed, so it can never delay a delivery. `GET /api/matches/:id/catchup?since=<seq>`
returns the same thing for a fan who reloads instead.

**Commentary in the fan's language.** A socket may ask for `lang=en`, `hi` or
`hinglish`, and the choice is remembered per fan in the browser. Every ball gets a
line in every active language the moment it is bowled, and a model line replaces it
within a cycle ([what the model actually writes](#what-the-model-actually-writes-and-how-often)).
Lines are generated **once per ball per active language, never per fan**: with 50 fans split across all
three languages the queue produces three lines a ball, not fifty, and a language
nobody is watching costs nothing. Each line is cached in `commentary` under
`(matchId, ballSeq, lang)`. Hindi and Hinglish have hand-written templates for every
outcome — dot, single, boundary, six, wicket, wide, no-ball, bye, leg-bye — so a fan
on Hindi sees Hindi even when the model is unreachable, and the number guardrail
normalises Devanagari digits before checking them so a Hindi line is held to the same
standard as an English one.

**Data Saver mode.** `mode=lite` switches the socket to a compact encoding: short
keys, codes instead of words for extras and dismissals, a player's position in the
squad instead of their name (the squad is sent once, in `hello`), and the three
numbers the scoreboard needs instead of a formatted score object. `"type": "ball"` and
the integer `"seq"` are untouched, so the contract and the replay logic are exactly as
before; the client decodes each message back into the same shape the rest of the UI
already used. Commentary is limited to wickets and boundaries, and chat and
leaderboard pushes to one every five seconds. Over a 120-ball sample the ball messages
alone fall from 428 to 122 bytes each, **71.4% smaller**; over a live socket, with
commentary and win probability included, 25 clients of each mode watching the same 25
balls received 19,527 bytes against 6,231, **68.1% less**. The server counts the bytes
it sends and what they would have cost in full, and the page shows "Data saved this
match: X KB (Y%)".

**Crowd Pulse.** Fans tap one of five reactions on the ball they just watched, and
everyone sees a stadium noise meter and the counts under each ball. The expensive way
to build this is to broadcast every tap; this does the opposite. A tap is an HTTP
`POST` that updates a counter, and the crowd goes out as a single `pulse` message
**at most once a second per match**, whether ten people are tapping or ten thousand
— the cost of the crowd is set by the clock, not by its size (Data Saver sockets get
it once every five seconds). Only the last three balls are open, one reaction per fan
per ball (changing it moves the vote rather than adding one), ten taps per ten
seconds, and only the five listed emoji; everything else is a `400`, a `409` or a
`429`. Counts live in memory on one instance and in Redis when `REDIS_URL` is set
(`HINCRBY` for the tallies, a fan-to-emoji hash so a changed vote cannot double, and
a per-second counter so the meter measures the whole crowd), and a ball's final
counts are written to `reactions` once it leaves the window. `intensity` is reactions
a second over the last ten seconds against the loudest this match has been, so it is
relative by design: after a huge spike a quiet over reads low, which is what a noise
meter should do. Measured: with 50 fans tapping on every ball, **1,200 reactions
accepted and nothing missed, duplicated or out of order**, and the ball fan-out still
p95 102 ms against a one-second target.

**Private prediction leagues.** A fan creates a league, shares a six-character code
— from an alphabet with no `0`, `O`, `1` or `I` in it, because a code gets read down
a phone — and friends who join see a leaderboard of just their group. There are no
new predictions and no second scoring path: a league's standings are the **same
scored predictions as the main game**, aggregated once for the whole match and then
filtered to each league's members in memory, so one aggregation serves every league
and a fan's points cannot differ between the two boards. After each over is scored,
each affected league's standings are pushed to its connected members and to nobody
else; the addressing travels in the bus envelope rather than in the payload, so no
client is ever told who else is in a league. Membership is checked on every endpoint
(`403` otherwise), a league holds at most 50 members and a fan may be in at most 10,
the owner can rename and remove, and an owner who leaves hands the league to whoever
joined first — the last member out deletes it rather than leaving an orphan. 22 tests
cover it, including one that asserts a fan's league points equal their main-board
points for the same match.

## How a reconnecting fan gets the balls they missed

The client remembers the highest `seq` it has seen and reconnects with
`?since=<lastSeq>`. On the server, the catch-up runs in a fixed order:

1. **Register first, then read.** The socket joins the hub immediately, marked
   `catching_up`. From that moment every new ball for the match is pushed into that
   socket's own buffer instead of being written to it.
2. **Replay from the database.** Balls with `seq > since` are read in batches,
   ordered by `seq`, and written in order.
3. **Flush the buffer.** Whatever arrived during those reads is sorted by `seq` and
   written, skipping anything already sent, and the socket is marked `live`. The
   flush and the state change happen in the same synchronous step, so no ball can
   fall into the gap between them.
4. **Guard every send.** Each socket tracks `lastSentSeq`; a ball at or below it is
   dropped. That makes the whole path idempotent — a duplicate is impossible, and
   so is a ball out of order.

The client applies the same rule on its side, ignoring any `seq` at or below its own
high-water mark, so even a double delivery would be invisible. `replay.test.ts`
drives the full cycle: watch three balls, disconnect, miss three, reconnect, and
assert the combined stream is `1..8` with no gaps and no repeats.

A heartbeat pings every 15 seconds and terminates a socket that misses a pong, and
the client reconnects with exponential backoff (1s, 2s, 4s, 8s, 15s, plus jitter).

## How the AI is kept from inventing statistics

Four rules, each enforced in code rather than in a prompt:

1. **Tools only.** `POST /ask` never lets the model touch the database. A fixed set
   of stat tools (`current_score`, `top_scorers`, `top_wicket_takers`, `batter_stats`,
   `bowler_figures`, `required_run_rate`, `boundaries_count`, `extras_breakdown`,
   `last_balls`, `partnership`, `over_runs`, `match_info`) run the queries. The model
   does two small jobs: pick one tool, then phrase that tool's output.
2. **A number check after generation.** Every number in the answer is compared with
   the numbers the tool returned. One that is not there means the model made it up,
   and the answer is thrown away in favour of a template built from the same data.
   `ai.test.ts` asserts this: given tool output of 10 runs, an answer claiming "87 for 2"
   is rejected and the fan is shown the correct line instead.
3. **A refusal when no tool fits.** "Who will win?", a player's career record, another
   match — the router returns no tool and the endpoint replies "I can only answer from
   this match's data, and it doesn't cover that."
4. **Commentary from the ball alone.** Each line is generated from that delivery's own
   JSON and the score after it, nothing else — and every line the model writes goes
   through the same number check before a fan sees it. The ball never waits for it:
   the template goes out with the ball and the model line replaces it when the next
   batch lands, as a separate `commentary` message carrying that ball's `ballSeq`.

Moderation follows the same pattern: a local list runs before the model, the model
is asked for strict JSON, and anything unparseable falls back to the local verdict.
With no `GROQ_API_KEY` at all, every one of these features still works — the suite
runs that way.

### What the model actually writes, and how often

Five features call the model. Each one has a fallback that produces the same kind of
output from the same data, and the fallback is the normal path more often than not.

| Feature | What the model is asked for | What happens without it |
| --- | --- | --- |
| Commentary | one sentence about one delivery, in `en`, `hi` or `hinglish` | a hand-written template line per outcome, per language |
| Moderation | strict JSON: allow or block, and why | a local word list and a length check, which run first anyway |
| Ask the match | pick one stat tool, then phrase that tool's output | keyword routing to the same tool, then a template sentence |
| Catch-up recap | rewrite the gap's computed facts as prose | the computed recap, sent as it is |
| Innings summary | three highlights from the innings' computed facts | the same highlights, templated |

**It falls back whenever the model is slow, unreachable, rate-limited, off-format or
caught inventing a number** — all five are one code path (`completeOrFallback`), and
`GET /api/metrics` counts them per feature under `llm`, split into `llm`, `fallback`
and `timeout`, so which path the app is really taking is never a guess. A fallback is
not an error: nothing 500s and the fan sees a grounded line either way.

**Every ball gets a model line, and no ball waits for one.** A ball every 2.5 seconds
is 24 commentary calls a minute if each ball is written on its own, and a free
provider key is metered in requests — the key used here allows **100 requests a day
and 8,000 tokens a minute per model** (the `x-ratelimit-*` headers on any response
give your own numbers). So the lines are written in batches instead:

1. The ball is stored and broadcast. Its **template line goes out with it**, so the
   feed is never waiting on a model.
2. Every `COMMENTARY_BATCH_MS` (12 s), **one call** asks the model to write every ball
   that still has no model line — up to `COMMENTARY_BATCH_SIZE` of them — as a JSON
   object keyed by `seq`, from those balls' own facts and nothing else.
3. Each returned line is checked by the number guardrail against **that ball's** facts.
   A line that passes is stored and pushed as a `commentary` message, and the page
   swaps the template for it; the ball feed itself does not move.
4. A failed call, a missing line, or one the guardrail refuses leaves that ball queued
   with its template showing, to be tried again next cycle. A `429` stands the batch
   down for a minute. Nothing is ever left without a line.

That turns 24 calls a minute into five, so a key that could never afford a line per
ball can give every ball a line. Measured on a live run at 2 s a ball: **11 calls
wrote 71 of 71 balls asked for**, no rejections, no rate limiting, and **42 of the
last 50 balls** had a model line — the other 8 were bowled after the last cycle and
were still showing their templates, which is the design rather than a gap. A socket
watching for 32 s saw the pattern plainly: templates arriving with each ball, then a
burst of model lines for the balls just before them.

**Check what your own key does before judging the output:** `npm run llm:check` makes
one real call per feature and prints, for each, whether the model answered or the
template did. On the key used here it reports **7 of 9 checks answered by the model**
(the other two never reach it: the local word list catches an abusive line in 1 ms,
and the router refuses an out-of-scope question before any call). Not every Groq
account can reach every model — if the configured `GROQ_MODEL` is not on your key,
every feature quietly serves its fallback and the check is how you find out:

```bash
curl -H "Authorization: Bearer $GROQ_API_KEY" https://api.groq.com/openai/v1/models
```

## What breaks first at 100,000 fans

**First: the single process holding the sockets — and it is memory, not CPU.** This
is now measured rather than guessed ([Where it actually breaks](#where-it-actually-breaks)).
A connected socket costs about **30–45 KB** of socket and buffer memory and about
**25 µs of event loop per ball**. At 100,000 sockets that is 3–4.5 GB of memory before
any application state and 2.5 seconds of synchronous fan-out for a single ball — one
process would spend every ball interval doing nothing but writing. On the laptop used
here the memory wall arrived first and hard: 4,000 sockets produced a 12.5-second
event-loop stall and then killed the process with an allocation failure, while the CPU
was still only half of one core.
*Fix:* the frame is already serialised once per ball per format rather than once per
socket, and a socket that stops reading is dropped instead of queued for. Past that,
the fix is horizontal: many instances behind a load balancer with sticky sessions, with
Redis pub/sub distributing each ball to every instance — the `REDIS_URL` path in this
repo already does exactly that, with a Redis lock making sure only one instance
generates balls. The measurements put a safe instance at 3,000–5,000 sockets (3,000 was
comfortable at 12% of a core and 142 MB), so 100,000 fans is 20–30 instances: a capacity
problem rather than an architectural one.

**Second: MongoDB write and read load.** Ball writes stay trivial — one document
every 2.5 seconds — but the replay reads do not. A stadium-sized reconnect storm
(a mobile network blip) means tens of thousands of `seq > since` queries within
seconds.
*Fix:* serve replay from an append-only cache of recent balls per match (the last
two overs covers almost every reconnect), put the `balls` collection behind a read
replica, and serve older ranges as immutable, CDN-cacheable JSON, since a ball never
changes once written.

**Third: the LLM.** Commentary is already one call per ball and not per fan, which is
the important part, but at 100,000 fans the per-fan features are the risk: "Ask the
match" at even 1% engagement is 1,000 questions a minute, well past a free tier.
*Fix:* cache commentary per ball (one line serves every fan), cache Ask answers by
`(matchId, normalised question, lastSeq)` so the same question in the same over is
answered once, queue the rest with a visible position, and fall back to the template
answers under load — they are already correct, just plainer.

Chat is the fourth, and the cheapest to fix: at that size it stops being one room.
Shard it, sample what is displayed, and keep the per-user rate limit in Redis rather
than in process memory — that last part is already done: with `REDIS_URL` set, every
chat, ask and reaction window is a Redis sorted set trimmed by one Lua script, so five
messages on one instance and one on another is still six against the limit.

**Why reactions are aggregated and not fanned out.** Crowd Pulse is the one feature
where the crowd itself is the load, so it is built the way the fan-out has to work at
that size. If each tap were broadcast, 100,000 fans tapping once a ball would mean
100,000 inbound writes multiplied by 100,000 outbound frames — 10,000,000,000 sends a
ball, which is not a tuning problem but a different architecture. Counting instead
turns it into one `INCR` per tap and **one message a second per match**, so the
outbound cost is fixed at (sockets × 1 per second) no matter how loud the ground
gets, and a fan who taps sees their own count immediately from the POST's own
response rather than waiting for the broadcast. The same reasoning sets the rest of
the shape: the inbound side is bounded by a ten-per-ten-seconds limit and a
three-ball window, so the counters a match needs are tiny and short-lived; the
tallies live in Redis so instances count one crowd rather than several; and the
meter's reading is derived from a per-second counter instead of a list of every
reaction, so memory does not grow with attendance. What would break first is the
inbound HTTP path, not the fan-out — at 100,000 fans that is tens of thousands of
authenticated POSTs a second, which wants a token check without a database read and
the counter writes batched per instance before they reach Redis.

## End-to-end tests

Fourteen Playwright tests drive a real Chromium against the real server and the real web
client — no mocks anywhere. They start both servers themselves; the only thing that has
to be running already is MongoDB.

```bash
docker compose up -d                 # or any mongod on 127.0.0.1:27017
npm run e2e                          # builds the client for the test ports, then runs
npm run e2e:only                     # skip the rebuild
npm run e2e:ui                       # watch them run
```

What they check, in a browser: the scoreboard moving on its own with no refresh;
switching commentary language and keeping the feed; turning Data Saver on and still
receiving balls; **losing the connection for ten seconds of match and coming back to
every missed ball and a “Kya chhoota?” recap**; signing up, chatting, being refused for
abuse, calling an
over and seeing the call locked when that over starts, asking a question that is
answered from the match and one that is refused; tapping a reaction and watching the
crowd meter; creating a league and having a second browser join it with the code; the
admin pausing and restarting the match from `/admin`; a fan being kept out of
`/admin`; and asking by voice — a spoken question submitting itself, the answer read
back, a typed question left unspoken, a refused microphone explaining itself, and the
controls absent in a browser without speech recognition.

They run against the match at **one ball a second** (`playwright.config.ts`) so an over
takes six seconds, which is what makes the prediction-lock and reconnect tests quick.
The reconnect test does not use `context.setOffline`: Chromium keeps an established
WebSocket flowing through it, so the test closes the socket from the page and sends the
retries nowhere instead — a real gap, and the server log shows the reconnect replaying
sixteen balls. `NEXT_PUBLIC_*` values are compiled into the bundle, so `npm run e2e`
rebuilds the client for the test port first — that is all `scripts/buildE2eWeb.mjs`
does. Run `npm run build --prefix web` afterwards to point it back at port 4000.

## Accessibility and how it measures

Lighthouse, mobile preset, against the production build of `/match/demo` with the match
live and a ball every 2.5 seconds. Same laptop as everywhere else in this README — a
12th-gen i5-1235U with 7.7 GB of RAM, most of it already spoken for — and Lighthouse's
mobile preset throttles the CPU 4× on top of that, so the run-to-run spread is wide.
Five consecutive runs:

| run | Performance | Accessibility | Best practices | SEO | FCP | LCP | TBT | CLS |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 91 | 100 | 100 | 90 | 0.9 s | 2.0 s | 350 ms | 0.02 |
| 2 | 84 | 100 | 100 | 90 | 0.9 s | 2.1 s | 580 ms | 0.00 |
| 3 | 76 | 100 | 100 | 90 | 0.8 s | 2.3 s | 1,000 ms | 0.05 |
| 4 | 75 | 100 | 100 | 90 | 0.8 s | 2.3 s | 1,140 ms | 0.05 |
| 5 | 79 | 100 | 100 | 90 | 0.8 s | 2.2 s | 850 ms | 0.00 |
| **median** | **79** | **100** | **100** | **90** | 0.8 s | 2.2 s | 850 ms | 0.02 |

**Accessibility and Best practices are at 100 and stay there. Performance is not: the
median is 79, with 91 on the quietest run.** Everything in that score but total
blocking time is comfortably green — first paint 0.8 s, layout shift 0.02 — and the
blocking time is React hydrating a client-rendered match page under a 4× CPU
throttle on a machine with about 700 MB free. It is the one number this round did not
get to 90, and the honest answer for it is architectural rather than a tweak: render
the scoreboard and the first overs on the server and hydrate the live parts only,
which is a bigger change than this round is for.

What the audit did change, all of it measured before and after:

- **Dark-mode contrast.** White on `pitch-500` reads 3.7:1 and black on it 4.2:1 —
  both fail AA for body text. Every filled green control is now `pitch-600` with white
  (7.1:1), the four and six chips in the feed are `pitch-700` and `pitch-600`, and the
  green used for *text* is a new `pitch-300` (9.9:1 on the page background) rather than
  `pitch-500` at 3.6:1. Accessibility 97 → 100.
- **Reaction buttons.** Their accessible name now carries the count they show
  ("React with fire, 3 so far"), so the name and the visible label agree.
- **Layout shift.** The scoreboard skeleton is the shape of the real card rather than
  two short bars, the win-probability chart keeps its height in every state, and the
  status line reserves its width. CLS 0.18 → 0.02.
- **Hydration.** The panels that are not the match — leaderboard, leagues, Ask, chat —
  mount on the first idle callback ([`web/lib/useIdle.ts`](web/lib/useIdle.ts)), so the
  score, the worm and the ball feed become interactive in their own, shorter task.
- **Bytes.** The API now gzips its JSON (`compression`): a match of commentary goes
  from 22 KB to 2.8 KB, and the three loads a page makes from 49 KB to about 8 KB. The
  WebSocket is deliberately left uncompressed — per-message deflate would cost CPU on
  every ball for every socket, which is exactly what the ramp measured as the ceiling.
- **A page that has just opened asks for the last 30 balls**, not the first 30
  (`?latest=1`), and the socket now opens only once that read is back, so it asks for
  `since=<the seq it already has>`. Before this, every page load replayed the *whole
  match* over the socket and a brand-new visitor was shown a "Kya chhoota?" recap of
  balls they had never missed.
- **Reduced motion.** `prefers-reduced-motion: reduce` stops the pulsing live dot, the
  loading shimmer and the probability-bar transitions; everything they signal is in the
  text beside them.

Checked by hand at 360 px, in the same browser: the loading skeletons, the empty states
(no leagues, no predictions, an empty worm), the error states with their retry, and the
reconnecting banner. Every control is reachable and operable from the keyboard, the
skip link is the first stop, and each panel is a labelled landmark — which is also how
the Playwright tests find them, so a landmark that loses its name fails the build.

SEO reads 90 because Next streams the document's `<meta name="description">` in with
the body rather than in the first `<head>` flush; the tag is there in the HTML.

## Continuous integration

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs on every push and pull
request and does, in one job: `npm ci` for both packages (with the npm cache keyed on
both lockfiles), typecheck the server, typecheck the web client, run the whole test
suite, build both, start the built server, check `/api/health` and `/api/ready`, and
then **run a 50-client load test against it for 20 seconds** — which fails the build if
a single ball is missed, duplicated, delivered out of order or late by more than a
second.

A second job runs the Playwright tests in headless Chromium, with the browser cached
between runs and the HTML report kept as an artifact when something fails.

Three things keep it quick. A `mongo:7` service container stands in for the in-memory
MongoDB (`MONGODB_TEST_URI` tells the suite to use it, so no 100 MB binary is
downloaded on every run), the two jobs run in parallel, and a new push cancels the run
before it on the same branch.

## Watching it run

Three things answer "what is the server doing?" without attaching a debugger.

**`GET /api/metrics` (admin only).** One JSON snapshot of this instance: sockets per
match and per mode (full, Data Saver, still catching up), balls broadcast and
delivered, fan-out time (mean/p50/p95/p99/max), send failures, backpressure skips and
slow sockets dropped, replay connects and how many balls each replayed, model calls
per feature with model / fallback / timeout counts and latency, chat moderation checks
and blocks, rate-limit rejections per limit, wicket pushes sent / failed / expired, and
the process itself — RSS, heap, CPU as a percentage of one core, and event-loop lag
with the platform's timer resolution next to it, because on Windows a quiet loop still
reads about 15 ms and a number without its floor is a trap. `POST /api/metrics/reset`
starts the counters again, which is how the ramp test makes each step's numbers its
own. Everything is counted in memory: no database, nothing awaited, nothing on the
ball path.

**The `/admin` page.** The same numbers laid out for a human, refreshed every five
seconds, with the simulator controls underneath. It is linked as **Ops** in the header
for an admin and renders a plain "admin only" card for anyone else — the real check is
the server's, which answers `403`.

**One log line a ball.** `{"message":"ball","matchId":"demo","seq":412,"over":"8.4","storeMs":3.21,"fanoutMs":1.84,"sockets":2731}`
— the write time and the fan-out time for every delivery, which together are the whole
promise this app makes. `fanoutMs` is `null` when another instance did the fan-out,
rather than a number that would be a guess.

## Deploying

**Server — Render.** `render.yaml` in this repo describes the web service and a Redis
instance. Point it at the repository, then set `MONGODB_URI` (MongoDB Atlas),
`JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `CORS_ORIGIN` (the Vercel URL), and
optionally `GROQ_API_KEY`, `REDIS_URL` and the `VAPID_*` pair for wicket push. The
readiness check path is `/api/ready`, which pings MongoDB (and Redis when configured);
`/api/health` stays a bare `{"status":"ok"}` liveness probe. Render passes WebSocket
upgrades through on the same URL, so no extra configuration is needed. A `Dockerfile`
is included for Railway, Fly or any container host.

In production the server **refuses to start** without `MONGODB_URI` and a real
`JWT_SECRET`, or with `CORS_ORIGIN` left at `*`, and prints which one is missing
rather than coming up half-configured (`assertProductionConfig` in
`src/config/env.ts`). On `SIGTERM` it stops the simulator, tells every socket
“The server is restarting…” and closes with code 1012 so clients reconnect with their
own `since`, drains the commentary queue, releases the simulator lock and closes Mongo
and Redis before exiting.

**Web — Vercel.** Set the root directory to `web`, then `NEXT_PUBLIC_API_URL` to the
server URL and `NEXT_PUBLIC_WS_URL` to the same host with `wss://` and the `/ws` path.
Build command and output are the Next.js defaults.

**Two instances.** Set `REDIS_URL` on both and run them behind a load balancer with
sticky sessions. The instance that wins the Redis lock runs the simulator; the other
only fans out what arrives on the Redis channel, so both deliver every ball exactly
once.

## Also included

- **PWA.** A manifest and a service worker that keeps the app shell and the last
  scorecard readable offline; an offline visitor sees the last saved score marked
  as stale rather than an error.
- **Wicket alerts, over real Web Push.** “Alert me on wickets” subscribes the browser
  through the existing service worker (permission is asked inside the click, never on
  load) and the server pushes a notification after each wicket has been broadcast —
  never awaited, ten at a time, and an endpoint the push service has retired is
  deleted rather than retried. Without `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` the
  feature reports itself off with the reason, and the page falls back to raising the
  notification itself while it is open.
- **Ask the match out loud.** The voice button listens, shows what it is hearing as
  you speak, and sends the finished sentence as the question by itself — no button
  press to submit. The answer is then read back, because a fan watching a match is
  not looking at the page. Only a spoken question is answered aloud; a typed one
  stays silent unless you press **Read this out**, and the “Read answers aloud” tick
  box is remembered. Recognition follows the commentary language (`hi-IN` for Hindi,
  `en-IN` otherwise) while answers are read in English, which is the language they
  are written in. Both halves are the Web Speech API: present in Chrome, Edge and
  Chrome on Android, absent in Firefox, and recognition is unreliable in iOS Safari.
  Where it is missing the controls are not rendered at all and the text box answers
  the same questions; where the microphone is refused, the reason says to type
  instead. [`web/lib/useVoice.ts`](web/lib/useVoice.ts) holds both hooks, and
  [`e2e/voice.spec.ts`](e2e/voice.spec.ts) drives the whole path with the browser's
  speech APIs replaced — headless Chromium has no microphone.
- **Accessibility.** Semantic landmarks, labels on every input, a visible focus ring,
  a skip link, keyboard-operable controls, and an `aria-live="polite"` region that
  announces each new ball.
- **Production hardening.** `helmet` headers, a strict CORS allow-list built from
  `CORS_ORIGIN`, a 64 KB body limit that answers `413 payload_too_large`, JWT expiry,
  passwords of at least ten characters with a letter, a digit and four distinct
  characters, and an error handler that returns a code and a message with no stack
  trace, path or secret in it.
- **A real-provider check.** `npm run llm:check` makes one real call per AI feature —
  commentary in three languages, moderation on clean and abusive text, Ask on an
  answerable and an unanswerable question, the recap and the innings summary — and
  prints the output, whether the guardrail accepted it, and the latency. It needs
  `GROQ_API_KEY`, says so plainly without one, and is never part of `npm test`.

## Study notes

**[docs/WALKTHROUGH.md](docs/WALKTHROUGH.md)** explains, in plain English and with the
exact file and function for each: reconnect replay step by step, how the stats are
kept honest, the win-probability model and its constants, the Data Saver encoding,
Crowd Pulse aggregation, the wicket push path, the shared rate limits, and what breaks
first at 100,000 fans.
