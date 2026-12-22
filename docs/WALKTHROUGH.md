# Krikbuzz Live — walkthrough notes

Study notes for talking through this project out loud. Every section names the exact
file and function, so a question can always be answered by opening one of them.

Contents: [reconnect replay](#1-how-a-reconnecting-fan-gets-the-balls-they-missed) ·
[grounded stats](#2-how-the-stats-are-kept-honest) ·
[win probability](#3-the-win-probability-model) ·
[Data Saver](#4-data-saver-encoding) ·
[Crowd Pulse](#5-crowd-pulse-aggregation) ·
[wicket push](#6-wicket-alerts-over-web-push) ·
[shared rate limits](#7-rate-limits-shared-across-instances) ·
[what is measured](#8-what-the-server-reports-about-itself) ·
[100,000 fans](#9-what-breaks-first-at-100000-fans) ·
[what proves it](#10-what-proves-it-still-works)

---

## 1. How a reconnecting fan gets the balls they missed

**Files:** `src/ws/server.ts` (`parseQuery`, `catchUp`), `src/ws/hub.ts`
(`Hub.register`, `sendReplayChunk`, `goLive`, `broadcastBall`, `write`),
`src/models/ball.ts`, `web/lib/useMatchFeed.ts`. **Test:** `tests/replay.test.ts`,
`tests/hub.test.ts`.

The client remembers the highest `seq` it has seen and reconnects with
`?since=<lastSeq>` (`web/lib/useMatchFeed.ts` keeps it in a ref so a re-render cannot
lose it). On the server the order is fixed, and the order is the whole trick:

1. **Register before reading anything.** `hub.register(socket, matchId, since, …)`
   puts the socket in the match's set straight away, with `state: 'catching_up'`.
   From that instant, `broadcastBall` no longer writes to this socket — it appends to
   that client's own `buffer` array. The socket is a member of the match before a
   single row has been read, so there is no window in which a new ball has nowhere to
   go.
2. **Replay from MongoDB.** `catchUp` reads `{ matchId, seq: { $gt: since } }` sorted
   by `seq`, in chunks, up to `MAX_REPLAY_BALLS = 5000` (`src/ws/server.ts:17`), and
   writes each chunk with `hub.sendReplayChunk`. Chunking matters because a fan who
   has been away for an innings must not turn into one huge allocation.
3. **Flush the buffer and go live in the same step.** `hub.goLive(client, replayed)`
   sorts `client.buffer` by `seq`, writes anything not already sent, clears the buffer
   and sets `state: 'live'` — synchronously, with no `await` anywhere between. That is
   what makes the gap between "finished replaying" and "now receiving live" exactly
   zero balls wide.
4. **One last guard on every write.** Each client carries `lastSentSeq`; `Hub.write`
   drops any ball at or below it. So the path is idempotent: a ball that somehow came
   down both routes is sent once, and out-of-order delivery is impossible.
5. **The client re-applies the same rule.** `useMatchFeed` ignores any `seq` at or
   below its own high-water mark, so even a duplicated frame is invisible in the UI.

After the flush — never before it — `maybeSendRecap` builds the "Kya chhoota?" recap
on that one socket (section 2). A heartbeat (`HEARTBEAT_MS = 15_000`) terminates a
socket that misses a pong, and the client reconnects with backoff 1s, 2s, 4s, 8s,
15s plus jitter.

**How to show it:** `tests/replay.test.ts` watches three balls, disconnects, misses
three, reconnects with `since`, and asserts the combined stream is `1..8` — no gaps,
no repeats.

---

## 2. How the stats are kept honest

**Files:** `src/features/askTools.ts`, `src/features/ask.ts` (`selectToolLocally`,
`askMatch`, `REFUSAL`), `src/features/guardrail.ts` (`normaliseDigits`,
`collectNumbers`, `extractNumbers`, `checkNumbers`), `src/features/commentary.ts`,
`src/features/catchup.ts` (`buildCatchupFacts`, `templateRecap`),
`src/llm/index.ts` (`completeOrFallback`). **Tests:** `tests/guardrail.test.ts`,
`tests/ai.test.ts`, `tests/catchup.test.ts`.

The rule is that **the model never queries anything and never does arithmetic**. It
picks a tool and then phrases that tool's output.

- **Tools only.** `askTools.ts` holds twelve read-only queries over the stored balls:
  `current_score`, `top_scorers`, `top_wicket_takers`, `batter_stats`,
  `bowler_figures`, `required_run_rate`, `boundaries_count`, `extras_breakdown`,
  `last_balls`, `partnership`, `over_runs`, `match_info`. `selectToolLocally` matches
  the question against keyword patterns first; the model is only asked to choose when
  that is ambiguous.
- **A number check after generation.** `checkNumbers(answer, toolData)` pulls every
  number out of the generated sentence (`extractNumbers`, after `normaliseDigits`
  rewrites Devanagari digits so a Hindi line is held to the same standard) and
  compares it with the set of numbers the tool returned (`collectNumbers` walks the
  object). One number that is not in that set means the model invented it, and the
  template answer — built from the same tool output — goes out instead.
- **A refusal when no tool fits.** No tool matched means `REFUSAL`: *"I can only
  answer from this match's data…"*. Career records, other matches and "who will win"
  all land here.
- **Commentary from one ball.** `commentary.ts` passes that delivery's own JSON and
  the score after it, nothing else, and the line always goes out as a separate
  `commentary` message *after* the ball.
- **Every call is bounded and logged.** `completeOrFallback` gives each call
  `LLM_TIMEOUT_MS` (2 s by default) and logs which path was taken — `llm path` with a
  latency, or `llm fallback` with a reason — so "did the model answer this?" is a
  question the logs answer. `npm run llm:check` exercises all of it against the real
  provider when `GROQ_API_KEY` is set.

With no API key at all, every one of these features still works on templates. The
whole test suite runs that way.

---

## 3. The win probability model

**File:** `src/core/winProbability.ts` — pure, deterministic, no I/O and no model
call. **Tests:** `tests/winProbability.test.ts`, `tests/winProbability.api.test.ts`.

The shape of it: *how much batting resource is left* → *how many runs that is worth*
→ *compare with what is needed* → *squash through a logistic curve*.

- `RESOURCES` is a hand-built table in the spirit of DLS: rows are overs remaining,
  columns wickets lost, values the percentage of batting resource left. It is
  generated at module load from two small constant arrays —
  `ASYMPTOTIC_RUNS = [245, 230, 205, 175, 142, 112, 83, 57, 36, 17]` (what a team
  with that many wickets down could still make given unlimited overs) and
  `DECAY_PER_OVER = [0.048, … , 0.172]` (how fast that ceiling is approached, faster
  when few wickets are left). `resourcesRemaining(ballsRemaining, wicketsLost)`
  interpolates inside it.
- `expectedRemainingRuns` turns resource into runs. In a chase, that is compared with
  the runs still required; the difference is divided by `chaseSigma(ballsRemaining)`
  and passed to `logistic(z) = 1 / (1 + e^-z)`. **Sigma narrows as the chase
  shortens**, which is why one dot ball in the last over moves the number far more
  than one in the sixth.
- First innings has no target, so `projectedTotal` is compared with
  `PAR_SCORE = 165` and divided by `FIRST_INNINGS_RUN_SIGMA = 25`.
- The reading is clamped to `MIN_PCT = 1` … `MAX_PCT = 99` while the match is live —
  no model should ever claim certainty — and only `settled()` returns a true 0 or 100,
  once the result is actually decided.
- `findTurningPoints(series, …)` picks the three largest swings between consecutive
  readings; the match page links each one to its ball in the feed.

**Cost:** 0.13 microseconds a ball over 200,000 calls, and 18 microseconds to find
the turning points in a full 240-ball match. It is still computed *after* the
broadcast (`src/sim/simulator.ts`) and stored without being awaited, because the ball
path is not the place to find out that an assumption was wrong.

---

## 4. Data Saver encoding

**Files:** `src/ws/lite.ts` (`toLiteBall`, `toLite`, `extraCode`, `wicketCode`,
`legalBallsFromOvers`, `decodeLiteBall`), `src/ws/roster.ts`, `src/ws/hub.ts`
(`LITE_THROTTLE_MS`, `allowThrottled`, `write`, `usage`),
`web/lib/lite.ts`. **Test:** `tests/dataSaver.test.ts`.

A socket opened with `?mode=lite` gets the same feed in a compact encoding. Four
moves, in order of how much they save:

1. **Short keys.** `batsman` → `b`, `commentary` → `c`, and so on.
2. **Codes instead of words.** `extraCode` maps `wide | no-ball | bye | leg-bye` to a
   small integer; `wicketCode` does the same for dismissal kinds.
3. **Positions instead of names.** A player is their index in the squad, which is sent
   once in the `hello` message (`src/ws/roster.ts`); `decodePlayer` reverses it on the
   client.
4. **Three numbers instead of a score object.** Runs, wickets and legal balls;
   `formatOversFromLegalBalls` and `runRateFromScore` rebuild the display on the
   client, so no formatted string travels.

Two things are deliberately **not** changed: `"type": "ball"` and the integer `"seq"`.
That keeps the contract and all the replay logic identical — lite mode is a different
encoding of the same stream, not a different stream. On top of the encoding, chat,
leaderboard, pulse and league boards are throttled to one every
`LITE_THROTTLE_MS = 5000` (`Hub.allowThrottled`), and commentary is limited to
wickets and boundaries.

`Hub.write` serialises each format **once per ball, not once per socket**, and counts
both what it sent and what the full form would have cost; `Hub.usage` turns that into
the "Data saved this match: X KB (Y%)" line.

**Measured:** ball messages 428 → 122 bytes (71.4% smaller) over a 120-ball sample;
over a live socket with commentary and win probability included, 19,527 bytes against
6,231 for the same 25 balls — **68.1% less**.

---

## 5. Crowd Pulse aggregation

**Files:** `src/core/pulse.ts` (pure maths), `src/services/pulseService.ts` (state
and the once-a-second flush), `src/routes/matches.ts` (the `react` endpoint),
`web/components/CrowdPulse.tsx`. **Test:** `tests/pulse.test.ts`.

The expensive way to build this is to broadcast every tap. This does the opposite:
**count the taps, publish the crowd.**

- A tap is an HTTP `POST /api/matches/:id/react`, not a socket message. It updates a
  counter and returns the fan's own view immediately, so the UI never waits for a
  broadcast.
- The crowd goes out as a single `pulse` message **at most once a second per match**
  (`PULSE_INTERVAL_MS = 1000`; Data Saver sockets get it every five seconds). The cost
  of the crowd is set by the clock, not by its size.
- **The window is three balls** (`REACTION_WINDOW_BALLS = 3`, `openWindow(latestSeq)`),
  because a fan taps the ball they just watched, which may not be the newest one. Each
  `pulse` carries a `balls: [{ seq, counts }]` array for every open ball, so a late tap
  on ball *n-2* still reaches everyone within the same one-a-second budget.
- **One reaction per fan per ball.** `reactionDelta` turns a changed vote into
  *minus the old, plus the new*, so changing your mind moves the count instead of
  adding to it. Ten taps per ten seconds per fan, and only the five emoji in
  `REACTIONS`; anything else is a `400`, `409` or `429`.
- **The meter.** `ratePerSecond(times, now)` is reactions a second over
  `PULSE_WINDOW_MS = 10_000`. `intensityFrom(rate, peakRate)` reads that against the
  loudest the match has been, with `PEAK_FLOOR_PER_SECOND = 2` so three friends in a
  test match do not peg the meter at 100.
- **The peak decays.** A single roar used to flatten the rest of the match. `decayPeak`
  applies `peak' = rate + (peak - rate) × PEAK_DECAY_PER_SECOND^seconds` with
  `PEAK_DECAY_PER_SECOND = 0.97` — about 3% a second, a half-life near 23 seconds or
  nine balls. A new high is adopted instantly; an old one fades towards the current
  rate, so the ground can get loud again.
- **Where the counts live.** In memory on a single instance; in Redis when `REDIS_URL`
  is set — `HINCRBY` for the tallies, a fan→emoji hash so a changed vote cannot
  double-count, and a per-second counter so the meter measures the whole crowd rather
  than one instance's share. A ball's final counts are written to the `reactions`
  collection once it leaves the window.

**Measured:** 50 fans tapping on every ball for a minute — 1,200 reactions accepted,
0 rejected, nothing missed, duplicated or out of order, ball fan-out p95 102 ms
against a one-second target.

---

## 6. Wicket alerts over Web Push

**Files:** `src/services/pushService.ts` (`init`, `subscribe`, `unsubscribe`,
`notifyWicket`, `PUSH_CONCURRENCY`), `src/routes/push.ts`,
`src/models/pushSubscription.ts`, `src/sim/simulator.ts` (the call site),
`web/components/InstallAndAlerts.tsx`, `web/public/sw.js`. **Test:**
`tests/push.test.ts`.

- **Off by default, and honest about it.** With no VAPID keys, `init()` logs that push
  is off and `GET /api/push/key` returns `{ enabled: false, reason, publicKey: null }`.
  The UI reads that and shows the reason instead of a dead toggle; `subscribe` returns
  `503 push_disabled` rather than failing at send time.
- **Permission on click only.** The browser is asked for notification permission
  inside the click handler for "Alert me on wickets" — never on page load.
- **Never on the ball path.** `simulator.ts` calls `pushService.notifyWicket(...)`
  *after* the ball has been stored and broadcast, as `void …catch(...)`: it is never
  awaited, so a push service having a bad day cannot sit between a wicket and the
  people watching. `tests/push.test.ts` proves it with a sender that hangs — five
  wicket deliveries, slowest ball still under 500 ms.
- **Batched, with expiry handled.** Sends run through a worker pool of
  `PUSH_CONCURRENCY = 10`. An endpoint that answers `404` or `410` is **deleted**, not
  retried for ever; anything else is counted as a failure and left alone.

---

## 7. Rate limits shared across instances

**File:** `src/services/rateLimiter.ts` (`SlidingWindowLimiter`, `RateLimiter`,
`WINDOW_SCRIPT`, `chatLimiter`, `askLimiter`, `reactionLimiter`),
`src/bus/redisClient.ts`. **Test:** `tests/rateLimiter.test.ts`.

In-process, a limit is a sliding window of timestamps (`SlidingWindowLimiter`). That
is correct on one instance and wrong on two: five messages on instance A plus five on
instance B is ten, and the fan has beaten the limit by reconnecting.

With `REDIS_URL` set, each window becomes one Redis **sorted set** per user per limit,
`rl:<name>:<userId>`, scored by timestamp. One Lua script (`WINDOW_SCRIPT`) does the
whole decision atomically: `ZREMRANGEBYSCORE` drops anything older than the window,
`ZCARD` counts what is left, and only if there is room does it `ZADD` the new entry
and `PEXPIRE` the key. It returns `{ allowed, remaining, retryAfterMs }`, so the 429
can tell the fan exactly how long to wait.

**Fail open, not closed.** If Redis errors, `RateLimiter.check` logs
`rate limit: redis unavailable, using the local window` and falls back to the
in-process window. A broken cache should slow abuse down, not lock everyone out.

**Verified live:** two servers on 4001 and 4002 sharing one Redis, one fan alternating
between them — messages 1–5 returned `201`, and the sixth, on the *other* instance,
returned `429 rate_limited` with `retryAfterMs`.

---

## 8. What the server reports about itself

**Files:** `src/services/metrics.ts` (`Samples`, `MetricsRegistry`, `recordBall`,
`recordLlm`, `recordModeration`, `recordRateLimited`, `recordPush`),
`src/routes/metrics.ts`, `src/ws/hub.ts` (`socketCounts`, the timing in
`broadcastBall`), `src/sim/simulator.ts` (the per-ball log line),
`web/app/admin/page.tsx`. **Test:** `tests/metrics.test.ts`.

- **Cheap by construction.** Integers, a 500-value ring per measurement
  (`Samples`, which only sorts when a percentile is asked for), and Node's own
  `monitorEventLoopDelay` histogram. No database, nothing awaited, nothing on the ball
  path: `broadcastBall` records one duration after the loop it already ran.
- **Fan-out time is the headline.** `metrics.recordBall(seq, ms, delivered)` is called
  with the time the whole room took, so `fanoutMs.p95 / sockets` gives the per-socket
  cost (~25 µs) that the capacity answer in section 9 is built on.
- **Model calls are split three ways** — answered, fell back, timed out — per feature
  label, because the three call for different fixes: nothing, a better prompt, a longer
  budget. `completeOrFallback` decides which by matching the error text for a timeout.
- **Lag is reported with its floor.** `resolutionMs` travels with the event-loop lag,
  since a Windows timer cannot do better than about 15 ms and a reader who does not
  know that will think an idle server is in trouble.
- **Reset exists for the ramp.** `POST /api/metrics/reset` clears the counters so each
  step of a load test describes only itself. It changes nothing else: no other code
  reads these numbers.

---

## 9. What breaks first at 100,000 fans

Now measured rather than guessed. The whole ladder, the chart and the raw JSON are in
the README under [Where it actually breaks](../README.md#where-it-actually-breaks);
the short version is below.

**The measurements, on one laptop (7.7 GB, about 1 GB free, client and server and
MongoDB together):** a socket costs about **25 µs of event loop per ball** and
**30–45 KB of memory**. 3,000 sockets sat at 12% of one core and 142 MB, p95 69 ms.
3,000 sockets with a ball every 250 ms — 12,000 frames a second, the frame rate of
30,000 fans at the real interval — ran at 63% of a core, p95 154 ms. The first real
break came at **4,000 sockets**: a 12.5-second event-loop stall, 2,093 deliveries over
a second, and then the process dying with an allocation failure. Nothing was ever
missed, duplicated or delivered out of order, at any step.

In order, with what I would actually change.

**1. The single process holding the sockets — and it is memory first.** At the
measured 30–45 KB a socket, 100,000 of them is 3–4.5 GB before any application state;
at 25 µs a socket, one ball is 2.5 seconds of synchronous fan-out, so one process would
spend an entire ball interval doing nothing but writing. On this laptop the memory wall
arrived first, at 4,000 sockets, while the CPU was still at half a core.
*Change:* the frame is already serialised once per ball per format in `Hub.write`, so
the next step is horizontal: many instances behind a load balancer with sticky
sessions, Redis pub/sub distributing each ball to every instance, and a Redis lock
electing the one instance that bowls. That path exists in this repo
(`src/bus/eventBus.ts`, `src/bus/lock.ts`); at 5,000–10,000 sockets an instance it is 10–20
instances — a capacity problem, not a redesign.

**2. MongoDB replay reads.** Ball *writes* stay trivial (one document every 2.5 s).
Replay reads do not: a mobile-network blip is tens of thousands of `seq > since`
queries in a few seconds.
*Change:* serve replay from an append-only in-memory cache of the last two overs per
match (which covers almost every real reconnect), put `balls` behind a read replica,
and serve older ranges as immutable CDN-cacheable JSON — a ball never changes once
written, so it is perfectly cacheable.

**3. The LLM.** Commentary is already one call per ball for the whole ground, which is
the important part. The risk is the per-fan features: "Ask the match" at 1%
engagement is 1,000 questions a minute.
*Change:* cache Ask answers by `(matchId, normalised question, lastSeq)` so the same
question inside one over is answered once, queue the rest with a visible position, and
drop to the template answers under load — they are already correct, just plainer.

**4. The inbound HTTP path, including reactions.** The fan-out side of Crowd Pulse is
already flat (one message a second per match, whatever the attendance), so what breaks
is the *inbound* side: tens of thousands of authenticated POSTs a second, each one
currently re-reading its account.
*Change:* verify the JWT without a database read, batch counter writes per instance
before they reach Redis, and shard the rate-limit keys by user id.

**5. Chat stops being one room.** At that size a single stream is unreadable as well
as unservable.
*Change:* shard by region or fan group, sample what is displayed, and keep the
per-user window in Redis — which is now how it already works (section 7).

**Why Crowd Pulse is counted rather than broadcast:** if every tap were a broadcast,
100,000 fans tapping once a ball would be 100,000 inbound writes times 100,000
outbound frames — 10¹⁰ sends a ball. That is not a tuning problem, it is a different
architecture. Counting makes it one `INCR` per tap and one message a second, so the
outbound cost is (sockets × 1/s) no matter how loud the ground gets.

---

## 10. What proves it still works

**Files:** `.github/workflows/ci.yml`, `playwright.config.ts`, `e2e/match.spec.ts`,
`e2e/screenshots.spec.ts`, `scripts/demo.mjs`, `scripts/ramp.ts`,
`scripts/rampChart.ts`, `tests/helpers/globalSetup.ts`.

- **Three layers, deliberately.** Vitest covers the units and the HTTP contract
  against an in-memory MongoDB; Playwright drives a real Chromium against the real
  server and the built client; the ramp script measures the thing neither can — what
  happens at 1,000 sockets. Each layer is cheap enough to run at its own frequency:
  the first two on every push, the third by hand before a claim about capacity.
- **CI runs the same commands a reviewer would.** Install, typecheck both packages,
  the whole suite, build both, then start the built server and put 50 clients on it
  for 20 seconds — so a change that passes the tests but breaks the real socket path
  still fails. `tests/helpers/globalSetup.ts` honours `MONGODB_TEST_URI`, which is how
  the same suite runs against the `mongo:7` service container instead of downloading a
  binary on every run.
- **The browser tests follow the behaviour, not the markup.** They go through roles
  and labels (`getByRole('region', { name: 'Fan chat' })`), which means they double as
  an accessibility check: if a landmark loses its label the test stops finding it.
  The reconnect test is the one worth reading. `context.setOffline` turned out to be
  no use - Chromium keeps an established WebSocket flowing through it, and the test was
  passing on a recap the server sends to *any* client that connects with `since=0` - so
  it now closes the socket from inside the page and sends the retries nowhere. The
  server log shows what that buys: `client synced ... since=1844, replayed=16`.
- **One ball a second under test.** `BALL_INTERVAL_MS=1000` in the Playwright env, so
  an over is six seconds: a prediction can be made, locked and scored inside one test
  without any of it being slow. The simulator is the only thing that changes; the
  contract the tests assert against is the shipped one.
- **The screenshots are taken, not drawn.** `e2e/screenshots.spec.ts` runs the same
  flows at 390 px and 1280 px and writes the images in `docs/screenshots/`, on its own
  config so an ordinary `npm run e2e` never rewrites them.
- **The audit changed the product, not the score.** Lighthouse's accessibility pass
  found two things worth fixing - filled green controls that read 3.7:1 against their
  text, and reaction buttons whose accessible name did not contain the count they
  show - and its layout-shift trace found a scoreboard skeleton that was half the
  height of the real card. The performance trace found something better: every page
  load was replaying the whole match over the socket, because the socket opened before
  the first state read and therefore asked for `since=0`. That is also why a fan who
  had just opened the page was being shown a recap of balls they never missed.
- **`npm run demo` is the reviewer's path.** Containers up, API up, wait for the
  simulator to actually bowl, seed four fans with predictions, chat, reactions and a
  league, then the web client — because a match centre with an empty chat and an empty
  leaderboard demonstrates none of the things worth looking at.
