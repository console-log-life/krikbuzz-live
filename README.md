# Krikbuzz Live

A real-time cricket match centre. A simulator bowls a never-ending T20 match, every
delivery is stored with a strictly increasing sequence number and pushed to every
connected fan over a WebSocket, and fans can call the next over, chat, and ask
questions that are answered only from the match's own data.

- **Server** — Node 22+, TypeScript, Express, raw WebSockets (`ws`), MongoDB, optional Redis
- **Web** — Next.js App Router, TypeScript, Tailwind, mobile first
- **Tests** — Vitest and Supertest, 234 tests, plus a WebSocket load-test script

On top of the brief it also carries a live win probability with turning points, a
"Kya chhoota?" recap for fans who reconnect, commentary in English, Hindi and
Hinglish, and a Data Saver mode that cuts the feed by about 68%. See
[Beyond the brief](#beyond-the-brief).

## Live links

| What | URL |
| --- | --- |
| Web client | _add the Vercel URL after deploying_ |
| API | _add the Render URL after deploying_ |
| WebSocket | `wss://<render-url>/ws?matchId=demo&since=0` |
| Health | `https://<render-url>/api/health` |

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
    BUS["Event bus"]
  end

  subgraph Data
    MONGO[("MongoDB<br/>users · matches · balls · predictions<br/>chat · commentary · counters · win_probabilities")]
    REDIS[("Redis (optional)<br/>pub/sub + simulator lock")]
  end

  LLM["Groq<br/>commentary · moderation · Ask · summaries"]

  W -- "REST: auth, balls, predictions, chat, ask<br/>win-probability, turning-points, catchup" --> API
  W <-- "WS /ws?matchId&since&lang&mode<br/>ball · commentary · win_probability · catchup<br/>chat · leaderboard · over_end · innings_summary · data_usage" --> HUB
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
  API --> MONGO
  API -- "tool output only" --> LLM
  HUB -- "replay on connect" --> MONGO
```

The simulator never waits on anything slow. It assigns a sequence number with an
atomic `$inc`, stores the ball, broadcasts it, and only then works out the win
probability and queues the commentary. The catch-up recap is built after the replay
and the buffered flush, so it can never sit between a ball and the fan.

## Running it locally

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
```

### Environment

Server (`.env`, see `.env.example` for the full list):

| Variable | Default | Notes |
| --- | --- | --- |
| `PORT` | `4000` | API and WebSocket share it |
| `MONGODB_URI` | `mongodb://127.0.0.1:27017/krikbuzz` | required |
| `JWT_SECRET` | dev value | set a long random string in production |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | `admin@krikbuzz.local` | seeded on startup |
| `BALL_INTERVAL_MS` | `2500` | at least one ball every 3 seconds |
| `OVERS_PER_INNINGS` | `20` | |
| `REDIS_URL` | empty | optional; everything works without it |
| `GROQ_API_KEY` | empty | optional; every AI feature falls back without it |
| `LLM_TIMEOUT_MS` | `2000` | after this, the fallback is used |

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
| GET | `/api/matches/:id/commentary?since=<seq>&lang=` | — | stored lines; `lang` is `en` (default), `hi` or `hinglish` |
| GET | `/api/matches/:id/win-probability?since=<seq>` | — | `{ "series": [...] }`, one reading per ball |
| GET | `/api/matches/:id/turning-points` | — | the three largest swings, biggest first |
| GET | `/api/matches/:id/catchup?since=<seq>` | — | the recap for a gap, or `{ "recap": null }` under six balls |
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

`GET /ws?matchId=demo&since=<seq>&lang=en&mode=full`

`lang` and `mode` are optional. `lang` is `en` (default), `hi` or `hinglish` and
picks the language of the `commentary` messages that socket receives; `mode=lite`
turns on Data Saver. A socket that leaves both out behaves exactly as it always did.

| Message | Carries |
| --- | --- |
| `ball` | `seq` (the feed position) and the full ball |
| `commentary` | `ballSeq`, `text`, `source`, `lang`, `notable` |
| `win_probability` | the `seq` of the ball it describes, and both sides' chances |
| `catchup` | the "Kya chhoota?" recap, to one socket after a long replay |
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

Chat and question rate limits are kept in process memory rather than in Redis. That
is correct for one instance, and for several behind a load balancer with sticky
sessions; see `src/services/rateLimiter.ts` for what a shared window would take.

Scoring itself lives in pure functions in `src/core/scoreboard.ts`: `applyBall(state, ball)`
returns a new state and never mutates its input. Wides and no-balls are not legal
balls and do not advance the over; byes and leg-byes are team runs but never batter
runs and are not charged to the bowler; overs read as `completedOvers.legalBallsInOver`
and the run rate is `runs / (legalBalls / 6)` to two decimals.

## Test and load-test results

234 tests across 16 files, all passing (`npm test`) — the 146 the brief asks for,
plus 88 for the features beyond it:

| File | Covers |
| --- | --- |
| `scoreboard.test.ts` | wides, no-balls, byes, wickets, over rollover, run rate, strike rotation |
| `predictions.unit.test.ts` | buckets, adjacency, points, runs in an over, tie-breaks |
| `predictions.flow.test.ts` | locking, one call per over, exact/adjacent/none, double-scoring, leaderboard |
| `api.contract.test.ts` | every endpoint: status codes, shapes, auth, admin-only simulate |
| `chat.test.ts` | the 5-per-10s limit, moderation in English and Hinglish, history |
| `hub.test.ts` | buffering, replay, dedupe, per-match isolation, closed sockets |
| `replay.test.ts` | connect, receive, disconnect, reconnect with `since`, no gaps or duplicates |
| `simulator.test.ts` | determinism, over rollover, new batters, innings end, cycles, restart |
| `ai.test.ts` | commentary templates, model fallbacks, moderation fallback, the guardrail |
| `guardrail.test.ts` | numbers in an answer checked against the tool output |
| `rateLimiter.test.ts` | the sliding window |
| `winProbability.test.ts` | the resource table, bounds, wickets and boundaries, end-of-match values, turning points |
| `winProbability.api.test.ts` | the series and turning-point endpoints, and the reading stored per ball |
| `catchup.test.ts` | the facts in a gap, the six-ball threshold, the guardrail, the message order |
| `commentaryLang.test.ts` | templates in all three languages, only active languages generated, per-fan delivery |
| `dataSaver.test.ts` | the compact encoding, the round trip, replay in lite mode, the bytes saved |

Load test, 50 clients for 60 seconds against a local server at the default 2.5 s
ball interval (Node 24.22, Windows 11, MongoDB 7 on the same machine):

```
mode                   full
clients requested      50
clients connected      50
distinct balls         29
live deliveries        1200
replayed on connect    250
bytes received         1057100 (21142 a client)
latency p50            6 ms
latency p95            16 ms
latency p99            18 ms
latency max            18 ms
over 1000 ms           0
missed balls           0
duplicate balls        0
out of order           0
RESULT: pass
```

The same test in Data Saver mode (`--mode lite`), which still delivers `type: "ball"`
with an increasing integer `seq`:

```
mode                   lite
clients requested      50
clients connected      50
distinct balls         55
live deliveries        1200
replayed on connect    1550
bytes received         558900 (11178 a client)
latency p50            6 ms
latency p95            11 ms
latency p99            13 ms
latency max            14 ms
over 1000 ms           0
missed balls           0
duplicate balls        0
out of order           0
RESULT: pass
```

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

Note for PowerShell users: `npm run loadtest -- --url ...` loses the arguments,
because PowerShell eats the `--`. Run `npx tsx scripts/loadtest.ts --url ...`
instead.

## Beyond the brief

Four features were added on top of the assignment. None of them changes an existing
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
`hinglish`, and the choice is remembered per fan in the browser. Lines are generated
**once per ball per active language, never per fan**: with 50 fans split across all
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
   JSON and the score after it, nothing else. If the model takes longer than two
   seconds or fails, a template line built from the same fields is used, and the line
   is always sent as a separate `commentary` message after the ball has gone out.

Moderation follows the same pattern: a local list runs before the model, the model
is asked for strict JSON, and anything unparseable falls back to the local verdict.
With no `GROQ_API_KEY` at all, every one of these features still works — the suite
runs that way.

## What breaks first at 100,000 fans

**First: the single process holding the sockets.** 100,000 WebSockets on one Node
process is roughly 5–10 GB of socket and buffer memory before any application state,
and every ball means 100,000 `JSON.stringify` and write calls from one event loop.
Well before memory runs out, the fan-out itself becomes the bottleneck and the tail
latency goes past a second.
*Fix:* serialise the frame once per ball instead of once per socket, then run many
instances behind a load balancer with sticky sessions, with Redis pub/sub
distributing each ball to every instance — the `REDIS_URL` path in this repo
already does exactly that, with a Redis lock making sure only one instance
generates balls. At roughly 5,000–10,000 sockets per instance that is 10–20
instances, which is a scaling problem rather than an architectural one.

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
than in process memory.

## Deploying

**Server — Render.** `render.yaml` in this repo describes the web service and a Redis
instance. Point it at the repository, then set `MONGODB_URI` (MongoDB Atlas),
`ADMIN_EMAIL`, `ADMIN_PASSWORD`, `CORS_ORIGIN` (the Vercel URL) and optionally
`GROQ_API_KEY`. The health check path is `/api/health`. Render passes WebSocket
upgrades through on the same URL, so no extra configuration is needed. A `Dockerfile`
is included for Railway, Fly or any container host.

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
- **Wicket alerts.** The match page raises a notification on each wicket once
  permission is granted. These are raised by the open page; waking a closed browser
  would need the Web Push protocol and a VAPID key pair, which is not set up here.
- **Voice input.** The "Ask the match" box uses the Web Speech API where the browser
  supports it.
- **Accessibility.** Semantic landmarks, labels on every input, a visible focus ring,
  a skip link, keyboard-operable controls, and an `aria-live="polite"` region that
  announces each new ball.
