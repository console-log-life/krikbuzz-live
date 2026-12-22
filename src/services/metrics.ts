import { monitorEventLoopDelay, type IntervalHistogram } from 'node:perf_hooks';
import { env } from '../config/env.js';

/**
 * In-process counters for the operational view.
 *
 * Everything here is cheap on purpose: integers, a ring of recent samples, and
 * one event-loop histogram from Node itself. Nothing is written to the
 * database, nothing is awaited, and nothing on the ball path waits on it — the
 * whole point is to be able to answer "what did the server actually do?"
 * without changing what the server does.
 */

/** How many recent values a sample ring keeps, enough for a stable p95. */
const SAMPLE_CAPACITY = 500;

/**
 * Sampling period of the event-loop histogram, in milliseconds.
 *
 * Reported with the lag, because it is also the floor: a timer cannot fire more
 * precisely than the platform's own granularity (about 15 ms on Windows), so
 * what matters in these numbers is the rise above the idle baseline, not the
 * distance from zero.
 */
const LOOP_RESOLUTION_MS = 10;

/** A fixed-size ring of recent numbers, with percentiles on demand. */
export class Samples {
  private readonly values: number[] = [];
  private next = 0;
  private total = 0;
  private sum = 0;

  constructor(private readonly capacity: number = SAMPLE_CAPACITY) {}

  push(value: number): void {
    if (!Number.isFinite(value)) return;
    this.total += 1;
    this.sum += value;
    if (this.values.length < this.capacity) {
      this.values.push(value);
      return;
    }
    this.values[this.next] = value;
    this.next = (this.next + 1) % this.capacity;
  }

  get count(): number {
    return this.total;
  }

  reset(): void {
    this.values.length = 0;
    this.next = 0;
    this.total = 0;
    this.sum = 0;
  }

  get mean(): number {
    return this.total === 0 ? 0 : round(this.sum / this.total);
  }

  percentile(fraction: number): number {
    if (this.values.length === 0) return 0;
    const sorted = [...this.values].sort((a, b) => a - b);
    const index = Math.min(
      sorted.length - 1,
      Math.max(0, Math.ceil(fraction * sorted.length) - 1),
    );
    return round(sorted[index] as number);
  }

  summary(): { count: number; mean: number; p50: number; p95: number; p99: number; max: number } {
    return {
      count: this.total,
      mean: this.mean,
      p50: this.percentile(0.5),
      p95: this.percentile(0.95),
      p99: this.percentile(0.99),
      max: this.values.length === 0 ? 0 : round(Math.max(...this.values)),
    };
  }
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

export interface LlmFeatureCounts {
  calls: number;
  llm: number;
  fallback: number;
  timeout: number;
  latency: ReturnType<Samples['summary']>;
}

/** One LLM feature's tally, kept per label (`commentary`, `ask_answer`, ...). */
class LlmFeature {
  calls = 0;
  llm = 0;
  fallback = 0;
  timeout = 0;
  readonly latency = new Samples(200);

  snapshot(): LlmFeatureCounts {
    return {
      calls: this.calls,
      llm: this.llm,
      fallback: this.fallback,
      timeout: this.timeout,
      latency: this.latency.summary(),
    };
  }
}

export type LlmPath = 'llm' | 'fallback' | 'timeout';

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
    fanoutMs: ReturnType<Samples['summary']>;
    sendFailures: number;
    backpressureSkips: number;
    slowSocketsClosed: number;
  };
  replay: { connects: number; ballsTotal: number; balls: ReturnType<Samples['summary']> };
  llm: Record<string, LlmFeatureCounts>;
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

export interface SocketCounts {
  total: number;
  byMatch: Record<string, { total: number; full: number; lite: number; catchingUp: number }>;
}

class MetricsRegistry {
  private readonly startedAt = Date.now();

  ballsBroadcast = 0;
  ballDeliveries = 0;
  sendFailures = 0;
  backpressureSkips = 0;
  slowSocketsClosed = 0;
  replayConnects = 0;

  replayBallsTotal = 0;
  moderationChecked = 0;
  moderationBlocked = 0;
  pushSent = 0;
  pushFailed = 0;
  pushRemoved = 0;

  readonly fanoutMs = new Samples();
  readonly replayBalls = new Samples();
  private readonly llmFeatures = new Map<string, LlmFeature>();
  private readonly rateLimitRejections = new Map<string, number>();

  private loop: IntervalHistogram | null = null;
  private lastCpu = process.cpuUsage();
  private lastCpuAt = Date.now();

  /** Starts the event-loop histogram. Called once, from the server entry point. */
  start(): void {
    if (this.loop) return;
    this.loop = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS });
    this.loop.enable();
  }

  stop(): void {
    this.loop?.disable();
    this.loop = null;
  }

  /** The fan-out of the most recent ball, for the per-ball log line. */
  private last: { seq: number; fanoutMs: number; delivered: number } | null = null;

  /** One ball, with how long the whole fan-out took and how many sockets got it. */
  recordBall(seq: number, fanoutMs: number, delivered: number): void {
    this.ballsBroadcast += 1;
    this.ballDeliveries += delivered;
    this.fanoutMs.push(fanoutMs);
    this.last = { seq, fanoutMs: Math.round(fanoutMs * 100) / 100, delivered };
  }

  /**
   * What the fan-out of this ball cost, if this instance did it.
   *
   * With Redis the fan-out happens in the subscription callback, which may not
   * have run yet when the simulator logs the ball; `null` then says plainly
   * that the number is not this instance's to report.
   */
  lastBall(seq: number): { fanoutMs: number; delivered: number } | null {
    if (!this.last || this.last.seq !== seq) return null;
    return { fanoutMs: this.last.fanoutMs, delivered: this.last.delivered };
  }

  recordReplay(balls: number): void {
    this.replayConnects += 1;
    this.replayBallsTotal += balls;
    // The ring keeps the last 500 for the percentiles; the total is its own
    // counter so it still reads true after the 501st reconnect.
    this.replayBalls.push(balls);
  }

  recordLlm(label: string, path: LlmPath, latencyMs: number): void {
    const feature = this.featureFor(label);
    feature.calls += 1;
    feature[path] += 1;
    if (latencyMs > 0) feature.latency.push(latencyMs);
  }

  recordModeration(blocked: boolean): void {
    this.moderationChecked += 1;
    if (blocked) this.moderationBlocked += 1;
  }

  recordRateLimited(name: string): void {
    this.rateLimitRejections.set(name, (this.rateLimitRejections.get(name) ?? 0) + 1);
  }

  recordPush(outcome: { sent: number; failed: number; removed: number }): void {
    this.pushSent += outcome.sent;
    this.pushFailed += outcome.failed;
    this.pushRemoved += outcome.removed;
  }

  private featureFor(label: string): LlmFeature {
    let feature = this.llmFeatures.get(label);
    if (!feature) {
      feature = new LlmFeature();
      this.llmFeatures.set(label, feature);
    }
    return feature;
  }

  /** CPU used since the previous call, as a percentage of one core. */
  private cpuPercent(): number {
    const now = Date.now();
    const usage = process.cpuUsage(this.lastCpu);
    const elapsedMs = Math.max(1, now - this.lastCpuAt);
    this.lastCpu = process.cpuUsage();
    this.lastCpuAt = now;
    const usedMs = (usage.user + usage.system) / 1_000;
    return round((usedMs / elapsedMs) * 100);
  }

  private loopLag(): MetricsSnapshot['process']['eventLoopLagMs'] {
    if (!this.loop) {
      return { mean: 0, p50: 0, p95: 0, p99: 0, max: 0, resolutionMs: LOOP_RESOLUTION_MS };
    }
    const toMs = (value: number): number => round(value / 1_000_000);
    return {
      mean: toMs(this.loop.mean),
      p50: toMs(this.loop.percentile(50)),
      p95: toMs(this.loop.percentile(95)),
      p99: toMs(this.loop.percentile(99)),
      max: toMs(this.loop.max),
      resolutionMs: LOOP_RESOLUTION_MS,
    };
  }

  snapshot(sockets: SocketCounts): MetricsSnapshot {
    const memory = process.memoryUsage();
    const mb = (bytes: number): number => round(bytes / (1024 * 1024));

    const llm: Record<string, LlmFeatureCounts> = {};
    for (const [label, feature] of this.llmFeatures) llm[label] = feature.snapshot();

    return {
      instanceId: env.instanceId,
      uptimeSeconds: Math.round((Date.now() - this.startedAt) / 1_000),
      sockets,
      balls: {
        broadcast: this.ballsBroadcast,
        deliveries: this.ballDeliveries,
        fanoutMs: this.fanoutMs.summary(),
        sendFailures: this.sendFailures,
        backpressureSkips: this.backpressureSkips,
        slowSocketsClosed: this.slowSocketsClosed,
      },
      replay: {
        connects: this.replayConnects,
        ballsTotal: this.replayBallsTotal,
        balls: this.replayBalls.summary(),
      },
      llm,
      moderation: { checked: this.moderationChecked, blocked: this.moderationBlocked },
      rateLimits: Object.fromEntries(this.rateLimitRejections),
      push: { sent: this.pushSent, failed: this.pushFailed, removed: this.pushRemoved },
      process: {
        rssMb: mb(memory.rss),
        heapUsedMb: mb(memory.heapUsed),
        externalMb: mb(memory.external),
        cpuPercent: this.cpuPercent(),
        eventLoopLagMs: this.loopLag(),
      },
    };
  }

  /** Test seam: forget everything counted so far. */
  reset(): void {
    this.ballsBroadcast = 0;
    this.ballDeliveries = 0;
    this.sendFailures = 0;
    this.backpressureSkips = 0;
    this.slowSocketsClosed = 0;
    this.replayConnects = 0;
    this.replayBallsTotal = 0;
    this.moderationChecked = 0;
    this.moderationBlocked = 0;
    this.pushSent = 0;
    this.pushFailed = 0;
    this.pushRemoved = 0;
    this.llmFeatures.clear();
    this.rateLimitRejections.clear();
    this.fanoutMs.reset();
    this.replayBalls.reset();
    this.loop?.reset();
  }
}

export const metrics = new MetricsRegistry();
