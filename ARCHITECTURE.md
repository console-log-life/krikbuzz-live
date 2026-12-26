# Krikbuzz Live — architecture

How the pieces fit together, what is stored where, how a ball travels from the
simulator to a phone, and what gives way first when the crowd gets large. The
[README](README.md) is the tour; this is the map.

One sentence first: **one Node process owns the match**. It assigns each ball a
sequence number, stores it, and pushes it to every connected socket before it does
anything else — win probability, commentary, league boards and recaps all run after
the ball has already left. Nothing slow is ever between a delivery and a fan.

## Contents

- [Deployment](#deployment)
- [Inside the server process](#inside-the-server-process)
- [Data model](#data-model)
- [Main flows](#main-flows)
- [Trade-offs and limits](#trade-offs-and-limits)
- [What breaks first at 100,000 fans](#what-breaks-first-at-100000-fans)

## Deployment

```mermaid
flowchart LR
  subgraph Browser["Fan's browser or phone"]
    PWA["Next.js 15 match centre<br/>App Router · React 19<br/>service worker · offline scorecard<br/>keeps lastSeq, reconnects with backoff"]
  end

  subgraph Vercel["Vercel"]
    WEB["Static shell + SSR<br/>NEXT_PUBLIC_API_URL<br/>NEXT_PUBLIC_WS_URL"]
  end

  subgraph Render["Render — one Node process per instance"]
    API["Express 4 REST API<br/>helmet · CORS allow-list · compression<br/>JWT auth, roles in middleware"]
    HUB["WebSocket hub (ws)<br/>Map&lt;matchId, Set&lt;socket&gt;&gt;<br/>replay · buffer · lastSentSeq · heartbeat"]
    SIM["Ball simulator<br/>one delivery every 2.5 s<br/>leader only"]
    JOBS["After the broadcast<br/>win probability · commentary batch<br/>over scoring · league boards · recap · pulse"]
  end

  subgraph Atlas["MongoDB Atlas"]
    DB[("krikbuzz<br/>balls · counters · matches · users<br/>predictions · chat_messages · commentary<br/>win_probabilities · reactions · leagues<br/>push_subscriptions")]
  end

  REDIS[("Redis — optional<br/>pub/sub across instances<br/>simulator leader lock<br/>shared rate limits · reaction counts")]
  LLM["LLM provider — OpenAI-compatible<br/>Gemini (gemini-3.5-flash-lite)<br/>or Groq (qwen/qwen3.8-27b)<br/>commentary · moderation · Ask · summaries"]
  PUSH["Web Push service<br/>wicket alerts, VAPID"]

  PWA -->|"HTTPS"| WEB
  PWA -->|"REST: auth, balls, state, predictions, chat,<br/>ask, react, pulse, win-probability, catchup, leagues"| API
  PWA <-->|"WSS /ws?matchId&amp;since&amp;lang&amp;mode&amp;token"| HUB
  SIM -->|"1. atomic seq  2. store  3. broadcast"| DB
  SIM --> HUB
  SIM -->|"4. only then"| JOBS
  JOBS --> DB
  JOBS --> HUB
  JOBS -->|"one call per batch of balls,<br/>never per fan"| LLM
  API --> DB
  API -->|"tool output only"| LLM
  API --> PUSH
  PUSH -.->|"notification"| PWA
  HUB <-.->|"every instance fans out<br/>what any instance publishes"| REDIS
  SIM -.->|"leader lock"| REDIS
  API -.->|"shared windows"| REDIS
  HUB -->|"replay: seq &gt; since"| DB
```

Both halves are stateless apart from the sockets they hold, so an instance can be
replaced at any time; a fan reconnects with `?since=<lastSeq>` and loses nothing.
Without `REDIS_URL` the process runs the whole thing alone, which is the default and
what the live link runs. With it, any number of instances serve the same match and
exactly one of them bowls.

## Inside the server process

The internal diagram — every message type, every queue, and which of them may touch
the model — lives in the README under
[Architecture](README.md#architecture). The ordering rule it encodes is the one
thing worth repeating here: `nextSeq` → store → broadcast → everything else. The
catch-up recap is built *after* the replay and the buffered flush, so it can never
sit between a ball and the fan.

## Data model

`balls` is the source of truth. Every number on screen is derived from it by pure
functions in `src/core/scoreboard.ts`, so the scoreboard can always be rebuilt from
the feed. Collection names are fixed in the schemas, not inferred.

| Collection | Key fields | Indexes |
| --- | --- | --- |
| `balls` | `matchId`, `seq`, `cycle`, `innings`, `over` (zero-based), `ballInOver`, `isLegal`, `runsBat`, `extras {type, runs}`, `wicket {kind, playerOut, bowlerCredited} \| null`, `batter`, `nonStriker`, `bowler`, `battingTeam`, `bowlingTeam`, `timestamp`, `score {runs, wickets, overs, runRate}` | `matchId` · **unique** `(matchId, seq)` · `(matchId, cycle, innings, over)` |
| `counters` | `_id` (the counter name, one per match), `seq` | `_id` |
| `matches` | `_id` (`"demo"`), `name`, `venue`, `format`, `oversPerInnings`, `status`, `cycle`, `teams.home/away {name, short, players[]}`, `currentInnings`, `battingTeam`, `bowlingTeam`, `target`, `result`, `startedAt`, `ballIntervalMs` | `_id` (the match id itself, no ObjectId) |
| `users` | `email`, `passwordHash` (bcrypt), `name`, `role` (`fan` \| `admin`) | **unique** `email` |
| `predictions` | `matchId`, `cycle`, `userId`, `userName`, `innings`, `over`, `bucket` (`0-5` \| `6-10` \| `11+`), `points`, `scoredAt`, `actualRuns`, `actualBucket` | `matchId` · `userId` · **unique** `(matchId, userId, innings, over)` · `(matchId, cycle, innings, over)` |
| `chat_messages` | `matchId`, `userId`, `userName`, `text` (≤ 280), `moderatedBy` (`llm` \| `fallback`), `createdAt` | `matchId` · `(matchId, createdAt desc)` |
| `commentary` | `matchId`, `ballSeq`, `lang` (`en` \| `hi` \| `hinglish`), `text`, `source` (`llm` \| `template`) | `matchId` · **unique** `(matchId, ballSeq, lang)` |
| `win_probabilities` | `matchId`, `ballSeq`, `cycle`, `innings`, `over`, `ballInOver`, `battingTeam`, `battingTeamPct`, `bowlingTeamPct` | `matchId` · **unique** `(matchId, ballSeq)` · `(matchId, cycle, ballSeq)` |
| `reactions` | `matchId`, `cycle`, `ballSeq`, `counts` (emoji → count), `total` | `matchId` · **unique** `(matchId, ballSeq)` |
| `leagues` | `name`, `code` (6 characters), `ownerId`, `ownerName`, `members[] {userId, userName, joinedAt}` | **unique** `code` · `members.userId` |
| `push_subscriptions` | `userId`, `matchId`, `endpoint`, `keys {p256dh, auth}`, `userAgent`, `lastSentAt` | `userId` · `matchId` · **unique** `endpoint` |

Four deliberate choices in that table:

- **`seq` comes from `counters`, not from a count of documents.** `findOneAndUpdate({_id}, {$inc:{seq:1}})` is atomic, so two instances can never hand out the same number, and `seq` keeps climbing across match cycles rather than resetting.
- **The prediction uniqueness index leaves `cycle` out**, exactly as the contract specifies. Since the demo match restarts for ever under the id `demo`, each new cycle clears the previous game's predictions, so the leaderboard always describes the game on screen.
- **`reactions` is written once per ball**, when that ball leaves the three-ball reaction window and its counts can no longer change. While a ball is open the counts live in memory, or in Redis when `REDIS_URL` is set.
- **`leagues` stores no points.** A league board is always computed from `predictions`, so a league can never disagree with the global leaderboard.

Chat, Ask and reaction rate limits live in process memory by default, and in Redis
sorted sets (trimmed by one Lua script) when `REDIS_URL` is set — so five messages on
one instance and one on another still count as six.

## Main flows

### 1. A ball, from the simulator to a phone

```mermaid
sequenceDiagram
  autonumber
  participant SIM as Simulator
  participant DB as MongoDB
  participant HUB as WS hub
  participant FAN as Fan
  participant JOB as After-broadcast work
  participant LLM as LLM

  SIM->>DB: findOneAndUpdate $inc, returns the next seq
  SIM->>DB: insert ball document
  SIM->>HUB: publish ball (in process, or via Redis)
  HUB->>FAN: ball message, seq n — one JSON.stringify per output format
  SIM->>JOB: win probability, commentary, scoring, pulse
  JOB->>DB: reading + template line
  JOB->>FAN: win_probability, commentary (template), over_end, leaderboard
  JOB-->>LLM: one batched call for the balls still without a model line
  LLM-->>JOB: one line per seq, as JSON
  JOB->>FAN: commentary (llm) — replaces the template in place
```

The frame is serialised once per ball per output format (normal and Data Saver),
not once per socket, and a socket that stops reading is dropped rather than queued
for.

### 2. Reconnect replay with `?since=seq`

The client remembers the highest `seq` it has seen and reconnects with
`?since=<lastSeq>`. On the server the order is fixed:

1. **Register first, then read.** The socket joins the hub immediately, marked `catching_up`; from that moment every new ball is pushed into that socket's own buffer instead of being written to it.
2. **Replay from the database.** Balls with `seq > since` are read in batches ordered by `seq` and written in order.
3. **Flush the buffer.** Whatever arrived during those reads is sorted by `seq` and written, skipping anything already sent, and the socket is marked `live` — in the *same synchronous step*, so no ball can fall into the gap between them.
4. **Guard every send.** Each socket tracks `lastSentSeq`; a ball at or below it is dropped, which makes the path idempotent.

The client applies the same high-water rule, so even a double delivery would be
invisible. A heartbeat pings every 15 s and terminates a socket that misses a pong;
the client backs off 1s, 2s, 4s, 8s, 15s with jitter. `tests/replay.test.ts` drives
the whole cycle and asserts the combined stream is contiguous.

If six or more balls were replayed, a recap of what was missed is built *after* the
flush and sent on the same socket, so catching up never delays the live feed.

### 3. Prediction lock and scoring

- A fan calls the **next** over with a bucket of `0-5`, `6-10` or `11+`. The request is accepted only while no ball of that over exists; the first ball of the over locks it, and a later attempt gets **409 `over_locked`**.
- One prediction per fan per over, enforced by the unique index — a duplicate is **409 `prediction_exists`**, not an overwrite.
- An unknown bucket is **400**, before anything is stored.
- When the over ends, the runs in that over (including extras) decide the actual bucket: **exact 10 points, adjacent 3, otherwise 0** (`0-5` is adjacent to `6-10`; `6-10` is adjacent to both; `11+` is adjacent to `6-10`).
- Scoring is **idempotent**: `scoredAt` is set in the same update that awards the points, so an over can never be scored twice.
- The new board is pushed as a `leaderboard` message, sorted by points with ties broken by the earliest prediction. `tests/predictions.live.test.ts` drives one fan from the POST to the socket message.

### 4. Chat: rate limit, then moderation

```
POST /api/matches/:id/chat
  ├─ not signed in            -> 401
  ├─ over 280 characters      -> 400
  ├─ 6th message in 10 s      -> 429 rate_limited  { retryAfterMs }
  ├─ model (or local filter)
  │   says abusive            -> 422 message_rejected   — not stored, not broadcast
  └─ allowed                  -> 201 + broadcast to every socket of the match
```

The window is **5 messages per 10 seconds per user**, sliding. Moderation asks the
model for strict JSON; if the model is slow, unavailable or off-format, a local
keyword check — English, Hindi and Hinglish — runs instead, so abuse is still
blocked with no provider at all. Which path cleared a message is recorded in
`moderatedBy`, so the README's claims can be checked against the database.

### 5. Batched AI commentary

Every ball gets a **template line immediately**, stored and broadcast with the ball,
so the feed is never blank and never waits. Each ball is then handed to
`commentaryBatcher`:

- a timer fires every `COMMENTARY_BATCH_MS` (default 12,000) and makes **at most one provider call per tick per language in use** — never one per ball, never one per fan;
- the call asks for a JSON object keyed by `seq`, covering up to `COMMENTARY_BATCH_SIZE` balls (default 12), oldest first, one language per call;
- every returned line is re-checked by the number guardrail against that ball's own facts; a line citing a number the ball does not contain is dropped and the ball stays queued;
- an accepted line is stored with `source: "llm"` and pushed as a `commentary` message that **replaces the template in place** on the page;
- a failure is retried on the next tick, up to three attempts; a `429` stands the batch down for 60 seconds; balls queued behind more than 240 others keep their template.

Measured on Gemini 3.5 Flash Lite: 15 cycles in three minutes, **47 of the last 50
balls** carrying a model-written line, at **4.8 provider calls a minute**.

### 6. Ask the match: tools, then a number guardrail

```mermaid
flowchart LR
  Q["Fan's question"] --> R{"Route to one tool"}
  R -->|"no tool fits"| REF["Refusal:<br/>'I can only answer from<br/>this match's data…'"]
  R -->|"tool chosen"| T["Run the stat tool<br/>against MongoDB"]
  T --> D["Tool output (JSON)<br/>+ a template sentence"]
  D --> W["Model rephrases<br/>— only this JSON"]
  W --> G{"Every number in the<br/>answer present in the<br/>tool output?"}
  G -->|"yes"| OUT["Answer, source: llm"]
  G -->|"no"| TPL["Template sentence,<br/>source: template"]
  D -.->|"model slow or down"| TPL
```

Four rules, each in code rather than in a prompt: the model never touches the
database (twelve fixed stat tools do); routing falls back to keyword matching when
the model is unavailable; every number in a generated answer must appear in the tool
output or the grounded template is sent instead; and anything no tool covers is
refused rather than guessed. The same guardrail guards commentary, the recap and the
innings summary.

## Trade-offs and limits

| Choice | Why | What it costs |
| --- | --- | --- |
| One process owns the match | Register-then-replay and `lastSentSeq` are only simple while one place decides the order | A single instance is a single point of failure; Redis pub/sub plus a leader lock is the way out, and it is already in the repo |
| `seq` from an atomic counter | Strictly increasing, gap-free, safe across instances | One extra round trip per ball — irrelevant at 2.5 s a ball |
| Templates first, model second | The feed never waits on a provider, and never looks blank | A fan may see a plainer line for a few seconds before it is replaced |
| Batched model calls | Cost scales with *balls*, not fans; survives a free tier | A model line can trail its ball by up to one batch interval |
| Guardrail drops wording, not facts | A wrong number is worse than a plain sentence | Some good answers are discarded as collateral |
| Reactions counted, not broadcast | The crowd is the load; counting makes the outbound cost fixed | The meter is a second behind the tap |
| Rate limits in memory by default | Correct and free for one instance | Needs `REDIS_URL` to be correct behind a load balancer; the Redis path exists and is tested |
| Scoreboard as pure functions | Rebuilt from `balls` at any time, and unit-testable without a database | State is recomputed rather than cached |
| Mongo for everything | One datastore to run, one to back up | Replay reads are the first thing to need a cache or a read replica |

Known limits, stated plainly: the match is a **simulator**, not a real feed; the
free-tier LLM has a daily request cap, so long runs end on templates (correctly, and
visibly, via `source`); push notifications need VAPID keys or the feature reports
itself off; and speech recognition is a browser API that Firefox does not implement
and iOS Safari implements unreliably, so the voice button is hidden where it is
missing.

## What breaks first at 100,000 fans

Measured, not guessed — the numbers come from the load tests in the
[README](README.md#where-it-actually-breaks).

1. **The single process holding the sockets — and it is memory, not CPU.** A socket
   costs 30–45 KB and about 25 µs of event loop per ball, so 100,000 sockets is
   3–4.5 GB before any application state and ~2.5 s of synchronous fan-out per ball.
   On the laptop used here 4,000 sockets produced a 12.5-second stall and then an
   allocation failure, while CPU was still under half a core.
   *Fix:* serialise once per format (done), drop slow readers (done), then go
   horizontal — many instances behind a sticky load balancer with Redis pub/sub and a
   Redis leader lock, which is the `REDIS_URL` path in this repo. A safe instance is
   3,000–5,000 sockets, so 100,000 fans is 20–30 instances: capacity, not
   architecture.
2. **MongoDB replay reads.** Ball writes stay trivial — one document every 2.5 s —
   but a stadium-sized reconnect storm means tens of thousands of `seq > since`
   queries within seconds.
   *Fix:* an append-only in-memory cache of the last two overs per match covers
   almost every reconnect; put `balls` behind a read replica; serve older ranges as
   immutable, CDN-cacheable JSON, since a ball never changes once written.
3. **The LLM.** Commentary is already one call per batch rather than per fan, which
   is the important part. The per-fan features are the risk: Ask at 1% engagement is
   1,000 questions a minute, far past any free tier.
   *Fix:* cache answers by `(matchId, normalised question, lastSeq)`, queue the rest
   with a visible position, and fall back to the template answers — already correct,
   just plainer.
4. **Chat**, the cheapest to fix: at that size it stops being one room. Shard it,
   sample what is displayed, and keep the window in Redis rather than in process
   memory — that last part is already done.

**Why reactions are aggregated rather than fanned out.** If each tap were broadcast,
100,000 fans tapping once a ball would be 100,000 inbound writes × 100,000 outbound
frames — ten billion sends a ball, a different architecture rather than a tuning
problem. Counting makes it one increment per tap and **one message a second per
match**, so the outbound cost is fixed at sockets × 1/s however loud the ground
gets, and the fan who taps sees their own count from the POST's own response. What
would break first there is the inbound HTTP path, which wants a token check without
a database read and counter writes batched per instance before they reach Redis.
