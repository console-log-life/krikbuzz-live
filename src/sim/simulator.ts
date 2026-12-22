import { env } from '../config/env.js';
import { logger } from '../util/logger.js';
import { Ball, toBallPayload, type BallPayload } from '../models/ball.js';
import { Match } from '../models/match.js';
import { Prediction } from '../models/prediction.js';
import { nextSeq } from '../models/counter.js';
import { BOWLER_CREDITED_WICKETS, snapshot, type BallInput } from '../core/scoreboard.js';
import { bucketForRuns } from '../core/predictions.js';
import { eventBus } from '../bus/eventBus.js';
import { enqueueCommentary } from '../features/commentary.js';
import { readingForBall, storeReading } from '../services/winProbabilityService.js';
import { summariseInnings } from '../features/inningsSummary.js';
import { scoreOver } from '../services/predictionService.js';
import { publishLeagueLeaderboards } from '../services/leagueBroadcast.js';
import { pushService } from '../services/pushService.js';
import { metrics } from '../services/metrics.js';
import { AWAY_TEAM, HOME_TEAM, type TeamSeed } from './teams.js';
import {
  newInnings,
  nextDelivery,
  restoreInnings,
  type InningsRuntime,
} from './engine.js';
import type { Rng } from './outcomes.js';

export type SimulatorAction = 'start' | 'pause' | 'reset' | 'speed';

/** How long the feed rests between innings and between match cycles. */
const INNINGS_BREAK_MS = 6_000;
const MATCH_BREAK_MS = 10_000;

export class Simulator {
  private timer: NodeJS.Timeout | null = null;
  private inFlight = false;
  private running = false;
  private pausedUntil = 0;
  private runtime: InningsRuntime;
  private cycle = 1;
  private intervalMs = env.ballIntervalMs;
  private readonly scoredOvers = new Set<string>();

  constructor(
    readonly matchId: string = env.demoMatchId,
    private readonly oversPerInnings: number = env.oversPerInnings,
    private readonly rng: Rng = Math.random,
  ) {
    this.runtime = newInnings(1, HOME_TEAM, AWAY_TEAM, this.oversPerInnings);
  }

  get isRunning(): boolean {
    return this.running;
  }

  get currentCycle(): number {
    return this.cycle;
  }

  get ballIntervalMs(): number {
    return this.intervalMs;
  }

  get innings(): InningsRuntime {
    return this.runtime;
  }

  /**
   * Makes sure the demo match exists and rebuilds the live state from the balls
   * already stored, so a restart continues the same game instead of a new one.
   */
  async init(): Promise<void> {
    const existing = await Match.findById(this.matchId).lean();

    if (!existing) {
      await Match.create({
        _id: this.matchId,
        name: `${HOME_TEAM.name} vs ${AWAY_TEAM.name}`,
        oversPerInnings: this.oversPerInnings,
        status: 'live',
        cycle: 1,
        teams: { home: HOME_TEAM, away: AWAY_TEAM },
        currentInnings: 1,
        battingTeam: HOME_TEAM.name,
        bowlingTeam: AWAY_TEAM.name,
        target: null,
        ballIntervalMs: this.intervalMs,
      });
      this.cycle = 1;
      this.runtime = newInnings(1, HOME_TEAM, AWAY_TEAM, this.oversPerInnings);
      logger.info('demo match created', { matchId: this.matchId });
      return;
    }

    this.cycle = existing.cycle ?? 1;
    this.intervalMs = existing.ballIntervalMs ?? this.intervalMs;
    const innings = existing.currentInnings ?? 1;
    const [batting, bowling] = this.teamsFor(innings);

    let target = existing.target ?? null;
    if (innings === 2 && target === null) {
      const firstInnings = await this.inningsRuns(1);
      target = firstInnings + 1;
    }

    const stored = await Ball.find({ matchId: this.matchId, cycle: this.cycle, innings })
      .sort({ seq: 1 })
      .lean();

    this.runtime = restoreInnings(
      newInnings(innings, batting, bowling, this.oversPerInnings, target),
      stored.map((ball) => this.toBallInput(ball)),
    );

    logger.info('simulator restored', {
      matchId: this.matchId,
      cycle: this.cycle,
      innings,
      balls: stored.length,
      runs: this.runtime.state.runs,
    });
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.schedule();
    logger.info('simulator started', { matchId: this.matchId, intervalMs: this.intervalMs });
  }

  pause(): void {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    logger.info('simulator paused', { matchId: this.matchId });
  }

  /** Starts a fresh match under the same id. Ball sequence numbers keep climbing. */
  async reset(): Promise<void> {
    const wasRunning = this.running;
    this.pause();
    await this.beginNewCycle();
    if (wasRunning) this.start();
  }

  setSpeed(intervalMs: number): void {
    this.intervalMs = Math.max(250, Math.min(60_000, Math.floor(intervalMs)));
    if (this.running) {
      this.pause();
      this.running = true;
      this.schedule();
    }
    void Match.updateOne({ _id: this.matchId }, { $set: { ballIntervalMs: this.intervalMs } }).catch(
      () => undefined,
    );
  }

  private schedule(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => {
      void this.tick();
    }, this.intervalMs);
    this.timer.unref?.();
  }

  /** Exposed so tests can drive the simulator without waiting on a timer. */
  async tick(): Promise<void> {
    if (!this.running || this.inFlight) return;
    if (Date.now() < this.pausedUntil) return;
    this.inFlight = true;
    try {
      await this.bowlOne();
    } catch (err) {
      logger.error('simulator tick failed', { error: (err as Error).message });
    } finally {
      this.inFlight = false;
    }
  }

  async bowlOne(): Promise<number> {
    const result = nextDelivery(this.runtime, this.rng);
    const ball = result.ball;

    // The sequence number is handed out by an atomic $inc, so concurrent writers
    // can never share one.
    const seq = await nextSeq(`balls:${this.matchId}`);

    const doc = {
      matchId: this.matchId,
      seq,
      cycle: this.cycle,
      innings: ball.innings,
      over: ball.over,
      ballInOver: ball.ballInOver,
      isLegal: ball.isLegal,
      runsBat: ball.runsBat,
      extras: ball.extras,
      wicket: ball.wicket
        ? {
            kind: ball.wicket.kind,
            playerOut: ball.wicket.playerOut,
            bowlerCredited: BOWLER_CREDITED_WICKETS.includes(ball.wicket.kind),
          }
        : null,
      batter: ball.batter,
      nonStriker: ball.nonStriker,
      bowler: ball.bowler,
      battingTeam: ball.battingTeam,
      bowlingTeam: ball.bowlingTeam,
      timestamp: new Date(),
      score: result.score,
    };

    const storeStartedAt = performance.now();
    await Ball.create(doc);
    const storeMs = Math.round((performance.now() - storeStartedAt) * 100) / 100;
    this.runtime = result.runtime;

    const payload = toBallPayload(doc);
    // Broadcast immediately. Commentary and prediction scoring are queued behind
    // it so nothing slow ever sits between a ball and the people watching.
    eventBus.publishBall({ type: 'ball', seq, matchId: this.matchId, ball: payload });

    // One line a ball: how long the write took and how long the fan-out took,
    // which together are the whole promise this app makes.
    const fanout = metrics.lastBall(seq);
    logger.info('ball', {
      matchId: this.matchId,
      seq,
      over: `${ball.over}.${ball.ballInOver}`,
      storeMs,
      fanoutMs: fanout?.fanoutMs ?? null,
      sockets: fanout?.delivered ?? null,
    });
    enqueueCommentary(payload);
    this.publishWinProbability(payload, result.runtime.state.legalBalls);

    // Wicket alerts to subscribed fans. After the broadcast, never awaited.
    if (payload.wicket) {
      void pushService
        .notifyWicket(this.matchId, payload)
        .catch((err: Error) => logger.warn('wicket push failed', { error: err.message }));
    }

    if (result.overComplete) {
      void this.finishOver(ball.innings, ball.over);
    }

    if (result.inningsComplete) {
      await this.finishInnings(ball.innings, ball.over, result.inningsEndReason);
    }

    return seq;
  }

  /**
   * Works out the chance each side now has and sends it as its own message. The
   * calculation is a table lookup and a logistic, so it costs nothing; the write
   * to the database is not awaited.
   */
  private publishWinProbability(payload: BallPayload, legalBalls: number): void {
    try {
      const reading = readingForBall(payload, {
        target: this.runtime.target,
        oversPerInnings: this.oversPerInnings,
        legalBalls,
      });
      eventBus.publishEvent(this.matchId, {
        type: 'win_probability',
        seq: reading.seq,
        matchId: this.matchId,
        battingTeamPct: reading.battingTeamPct,
        bowlingTeamPct: reading.bowlingTeamPct,
        innings: reading.innings,
        over: reading.over,
        ballInOver: reading.ballInOver,
        battingTeam: reading.battingTeam,
      });
      void storeReading(reading);
    } catch (err) {
      logger.warn('win probability failed', { seq: payload.seq, error: (err as Error).message });
    }
  }

  /** Scores the over's predictions and pushes the new leaderboard. */
  private async finishOver(innings: number, over: number): Promise<void> {
    const key = `${this.cycle}:${innings}:${over}`;
    if (this.scoredOvers.has(key)) return;
    this.scoredOvers.add(key);
    try {
      const outcome = await scoreOver(this.matchId, this.cycle, innings, over);
      eventBus.publishEvent(this.matchId, {
        type: 'over_end',
        matchId: this.matchId,
        innings,
        over,
        runsInOver: outcome.runsInOver,
        bucket: bucketForRuns(outcome.runsInOver),
        score: snapshot(this.runtime.state),
      });
      eventBus.publishEvent(this.matchId, {
        type: 'leaderboard',
        matchId: this.matchId,
        entries: outcome.leaderboard,
      });
      // Private leagues, after the main board and off the ball path.
      void publishLeagueLeaderboards(this.matchId).catch((err: Error) =>
        logger.warn('league leaderboards not pushed', { error: err.message }),
      );
    } catch (err) {
      this.scoredOvers.delete(key);
      logger.error('over scoring failed', { innings, over, error: (err as Error).message });
    }
  }

  private async finishInnings(
    innings: number,
    lastOver: number,
    reason: string | null,
  ): Promise<void> {
    // The closing over may be unfinished; its predictions are still settled.
    await this.finishOver(innings, lastOver);

    const score = snapshot(this.runtime.state);
    const runtimeSnapshot = this.runtime;
    void summariseInnings(this.matchId, this.cycle, innings, runtimeSnapshot)
      .then((summary) => {
        eventBus.publishEvent(this.matchId, {
          type: 'innings_summary',
          matchId: this.matchId,
          innings,
          highlights: summary.highlights,
          source: summary.source,
          score,
        });
      })
      .catch((err: Error) => logger.warn('innings summary failed', { error: err.message }));

    logger.info('innings complete', { innings, reason, runs: score.runs, wickets: score.wickets });

    if (innings === 1) {
      const target = this.runtime.state.runs + 1;
      const [batting, bowling] = this.teamsFor(2);
      this.runtime = newInnings(2, batting, bowling, this.oversPerInnings, target);
      this.pausedUntil = Date.now() + INNINGS_BREAK_MS;
      await Match.updateOne(
        { _id: this.matchId },
        {
          $set: {
            currentInnings: 2,
            battingTeam: batting.name,
            bowlingTeam: bowling.name,
            target,
          },
        },
      );
      return;
    }

    const firstInningsRuns = await this.inningsRuns(1);
    const secondInningsRuns = this.runtime.state.runs;
    const result =
      secondInningsRuns > firstInningsRuns
        ? `${AWAY_TEAM.name} won by ${10 - this.runtime.state.wickets} wickets`
        : secondInningsRuns === firstInningsRuns
          ? 'Match tied'
          : `${HOME_TEAM.name} won by ${firstInningsRuns - secondInningsRuns} runs`;

    await Match.updateOne({ _id: this.matchId }, { $set: { status: 'completed', result } });
    this.pausedUntil = Date.now() + MATCH_BREAK_MS;
    logger.info('match complete', { matchId: this.matchId, result });

    await this.beginNewCycle();
  }

  /**
   * Rolls the demo match over into a new game under the same id. The ball counter
   * is untouched, so `seq` stays strictly increasing for every connected client.
   */
  private async beginNewCycle(): Promise<void> {
    this.cycle += 1;
    this.scoredOvers.clear();
    this.runtime = newInnings(1, HOME_TEAM, AWAY_TEAM, this.oversPerInnings);

    // The contract puts a unique index on (matchId, userId, innings, over), so a
    // fan could not predict over 3 twice under the same match id. Clearing the
    // previous game's predictions keeps each cycle a fresh contest.
    await Prediction.deleteMany({ matchId: this.matchId });

    await Match.updateOne(
      { _id: this.matchId },
      {
        $set: {
          cycle: this.cycle,
          status: 'live',
          currentInnings: 1,
          battingTeam: HOME_TEAM.name,
          bowlingTeam: AWAY_TEAM.name,
          target: null,
          result: null,
          startedAt: new Date(),
        },
      },
    );

    eventBus.publishEvent(this.matchId, {
      type: 'leaderboard',
      matchId: this.matchId,
      entries: [],
    });

    logger.info('new match cycle', { matchId: this.matchId, cycle: this.cycle });
  }

  private teamsFor(innings: number): [TeamSeed, TeamSeed] {
    return innings === 1 ? [HOME_TEAM, AWAY_TEAM] : [AWAY_TEAM, HOME_TEAM];
  }

  private async inningsRuns(innings: number): Promise<number> {
    const last = await Ball.findOne({ matchId: this.matchId, cycle: this.cycle, innings })
      .sort({ seq: -1 })
      .select({ score: 1 })
      .lean();
    return last?.score?.runs ?? 0;
  }

  private toBallInput(ball: Record<string, any>): BallInput & { innings: number } {
    return {
      innings: ball.innings,
      isLegal: ball.isLegal,
      runsBat: ball.runsBat ?? 0,
      extras: { type: ball.extras?.type ?? null, runs: ball.extras?.runs ?? 0 },
      wicket: ball.wicket ? { kind: ball.wicket.kind, playerOut: ball.wicket.playerOut } : null,
      batter: ball.batter,
      nonStriker: ball.nonStriker,
      bowler: ball.bowler,
    };
  }

  stop(): void {
    this.pause();
  }
}

export const simulator = new Simulator();
