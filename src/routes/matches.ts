import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../util/async.js';
import { requireAdmin, requireAuth } from '../middleware/auth.js';
import { Match } from '../models/match.js';
import { Commentary } from '../models/commentary.js';
import { ballsSince, latestBalls, latestSeq } from '../services/ballService.js';
import { loadMatchStats } from '../services/statsService.js';
import {
  createPrediction,
  getLeaderboard,
  listPredictions,
} from '../services/predictionService.js';
import { listChatMessages, postChatMessage, MAX_CHAT_LENGTH } from '../services/chatService.js';
import { askMatch } from '../features/ask.js';
import { isLang } from '../features/commentaryTemplates.js';
import { turningPoints, winProbabilitySeries } from '../services/winProbabilityService.js';
import { recapSince } from '../services/catchupService.js';
import { askLimiter, reactionLimiter } from '../services/rateLimiter.js';
import { pulseService } from '../services/pulseService.js';
import { REACTIONS, isReaction } from '../core/pulse.js';
import { simulator } from '../sim/simulator.js';
import { BUCKETS } from '../core/predictions.js';
import { batterLines, bowlerLines, snapshot } from '../core/scoreboard.js';
import { badRequest, notFound, tooManyRequests } from '../util/errors.js';

export const matchesRouter: Router = Router();

const idParam = z.object({ id: z.string().trim().min(1).max(64) });

const predictionSchema = z.object({
  innings: z.coerce.number().int().min(1).max(2),
  over: z.coerce.number().int().min(0).max(49),
  bucket: z.enum(BUCKETS),
});

const chatSchema = z.object({
  text: z
    .string()
    .trim()
    .min(1, 'Message cannot be empty.')
    .max(MAX_CHAT_LENGTH, `Message cannot exceed ${MAX_CHAT_LENGTH} characters.`),
});

const askSchema = z.object({
  question: z.string().trim().min(3, 'Question is too short.').max(300),
});

const reactionSchema = z.object({
  seq: z.coerce.number().int().min(1),
  emoji: z.string().refine(isReaction, {
    message: `Reaction must be one of ${REACTIONS.join(' ')}.`,
  }),
});

const pulseQuery = z.object({
  seq: z.coerce.number().int().min(1).optional(),
});

const simulateSchema = z.object({
  action: z.enum(['start', 'pause', 'reset', 'speed']),
  intervalMs: z.coerce.number().int().min(250).max(60_000).optional(),
});

matchesRouter.get(
  '/matches',
  asyncHandler(async (_req, res) => {
    const matches = await Match.find().sort({ startedAt: -1 }).lean();
    const items = await Promise.all(
      matches.map(async (match) => ({
        id: match._id,
        name: match.name,
        venue: match.venue,
        format: match.format,
        status: match.status,
        oversPerInnings: match.oversPerInnings,
        currentInnings: match.currentInnings,
        battingTeam: match.battingTeam,
        bowlingTeam: match.bowlingTeam,
        target: match.target ?? null,
        result: match.result ?? null,
        teams: match.teams,
        lastSeq: await latestSeq(match._id),
        startedAt: match.startedAt,
      })),
    );
    res.json({ matches: items });
  }),
);

matchesRouter.get(
  '/matches/:id',
  asyncHandler(async (req, res) => {
    const { id } = idParam.parse(req.params);
    const match = await Match.findById(id).lean();
    if (!match) throw notFound(`Match ${id} does not exist.`);
    res.json({
      match: {
        id: match._id,
        name: match.name,
        venue: match.venue,
        format: match.format,
        status: match.status,
        oversPerInnings: match.oversPerInnings,
        currentInnings: match.currentInnings,
        battingTeam: match.battingTeam,
        bowlingTeam: match.bowlingTeam,
        target: match.target ?? null,
        result: match.result ?? null,
        teams: match.teams,
        cycle: match.cycle,
        lastSeq: await latestSeq(id),
      },
    });
  }),
);

/** The whole scoreboard in one read, for a client that has just loaded. */
matchesRouter.get(
  '/matches/:id/state',
  asyncHandler(async (req, res) => {
    const { id } = idParam.parse(req.params);
    const stats = await loadMatchStats(id);
    const state = stats.states[stats.currentInnings] ?? stats.states[1];
    const lastBall = stats.currentBalls[stats.currentBalls.length - 1] ?? null;

    res.json({
      match: {
        id: stats.matchId,
        name: stats.matchName,
        venue: stats.venue,
        status: stats.status,
        oversPerInnings: stats.oversPerInnings,
        currentInnings: stats.currentInnings,
        battingTeam: stats.battingTeam,
        bowlingTeam: stats.bowlingTeam,
        target: stats.target,
        result: stats.result,
      },
      score: state ? snapshot(state) : { runs: 0, wickets: 0, overs: '0.0', runRate: 0 },
      batters: state ? batterLines(state).filter((b) => !b.out).slice(0, 2) : [],
      scorecard: state ? batterLines(state) : [],
      bowlers: state ? bowlerLines(state).filter((b) => b.legalBalls > 0) : [],
      striker: lastBall?.batter ?? null,
      bowler: lastBall?.bowler ?? null,
      lastSeq: lastBall?.seq ?? 0,
      innings1: stats.states[1] ? snapshot(stats.states[1]) : null,
      innings2: stats.states[2] ? snapshot(stats.states[2]) : null,
    });
  }),
);

matchesRouter.get(
  '/matches/:id/balls',
  asyncHandler(async (req, res) => {
    const { id } = idParam.parse(req.params);
    const sinceRaw = req.query['since'];
    const since = Number(sinceRaw ?? 0);
    if (sinceRaw !== undefined && !Number.isFinite(since)) {
      throw badRequest('`since` must be a number.');
    }
    const limitRaw = Number(req.query['limit'] ?? 200);
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 500) : 200;

    // `latest=1` is for a page that has just opened: the last `limit` balls
    // rather than the first ones after `since`.
    const latest = req.query['latest'] === '1' || req.query['latest'] === 'true';
    const balls = latest
      ? await latestBalls(id, limit)
      : await ballsSince(id, since > 0 ? Math.floor(since) : 0, limit);
    res.json({ balls });
  }),
);

matchesRouter.get(
  '/matches/:id/commentary',
  asyncHandler(async (req, res) => {
    const { id } = idParam.parse(req.params);
    const since = Math.max(0, Number(req.query['since'] ?? 0) || 0);
    // `lang` is optional and defaults to English, so the old call still works.
    const langRaw = req.query['lang'];
    const lang = isLang(langRaw) ? langRaw : 'en';

    const docs = await Commentary.find({ matchId: id, lang, ballSeq: { $gt: since } })
      .sort({ ballSeq: 1 })
      .limit(200)
      .lean();
    res.json({
      lang,
      commentary: docs.map((doc) => ({
        ballSeq: doc.ballSeq,
        text: doc.text,
        source: doc.source,
        lang: doc.lang ?? 'en',
      })),
    });
  }),
);

matchesRouter.get(
  '/matches/:id/win-probability',
  asyncHandler(async (req, res) => {
    const { id } = idParam.parse(req.params);
    const since = Math.max(0, Number(req.query['since'] ?? 0) || 0);
    const series = await winProbabilitySeries(id, { since });
    res.json({ series });
  }),
);

matchesRouter.get(
  '/matches/:id/catchup',
  asyncHandler(async (req, res) => {
    const { id } = idParam.parse(req.params);
    const sinceRaw = req.query['since'];
    const since = Number(sinceRaw ?? 0);
    if (!Number.isFinite(since) || since < 0) throw badRequest('`since` must be a number.');

    const recap = await recapSince(id, Math.floor(since));
    res.json({
      recap: recap ? { text: recap.text, source: recap.source, facts: recap.facts } : null,
    });
  }),
);

matchesRouter.get(
  '/matches/:id/turning-points',
  asyncHandler(async (req, res) => {
    const { id } = idParam.parse(req.params);
    const countRaw = Number(req.query['count'] ?? 3);
    const count = Number.isFinite(countRaw) ? Math.min(Math.max(countRaw, 1), 10) : 3;
    res.json({ turningPoints: await turningPoints(id, count) });
  }),
);

matchesRouter.post(
  '/matches/:id/predictions',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { id } = idParam.parse(req.params);
    const body = predictionSchema.parse(req.body);
    const user = req.user!;
    const prediction = await createPrediction({
      matchId: id,
      userId: user.id,
      userName: user.name,
      innings: body.innings,
      over: body.over,
      bucket: body.bucket,
    });
    res.status(201).json({ prediction });
  }),
);

matchesRouter.get(
  '/matches/:id/predictions',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json({ predictions: await listPredictions(id, req.user!.id) });
  }),
);

matchesRouter.get(
  '/matches/:id/leaderboard',
  asyncHandler(async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json({ leaderboard: await getLeaderboard(id) });
  }),
);

matchesRouter.get(
  '/matches/:id/chat',
  asyncHandler(async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json({ messages: await listChatMessages(id) });
  }),
);

matchesRouter.post(
  '/matches/:id/chat',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { id } = idParam.parse(req.params);
    const body = chatSchema.parse(req.body);
    const user = req.user!;
    const message = await postChatMessage({
      matchId: id,
      userId: user.id,
      userName: user.name,
      text: body.text,
    });
    res.status(201).json({ message });
  }),
);

/**
 * One tap from one fan. Reactions are counted, never broadcast one by one: the
 * crowd is published as a single `pulse` message at most once a second.
 */
matchesRouter.post(
  '/matches/:id/react',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { id } = idParam.parse(req.params);
    const body = reactionSchema.parse(req.body);
    const user = req.user!;

    const decision = await reactionLimiter.check(`${id}:${user.id}`);
    if (!decision.allowed) {
      throw tooManyRequests('Too many reactions: 10 per 10 seconds.', {
        retryAfterMs: decision.retryAfterMs,
      });
    }

    const pulse = await pulseService.react({
      matchId: id,
      seq: body.seq,
      userId: user.id,
      emoji: body.emoji,
    });
    res.status(201).json({ pulse, yours: body.emoji });
  }),
);

matchesRouter.get(
  '/matches/:id/pulse',
  asyncHandler(async (req, res) => {
    const { id } = idParam.parse(req.params);
    const query = pulseQuery.parse(req.query);
    const seq = query.seq ?? (await latestSeq(id));
    if (seq <= 0) {
      res.json({ pulse: { seq: 0, counts: {}, top: [], total: 0, intensity: 0 } });
      return;
    }
    res.json({ pulse: await pulseService.view(id, seq) });
  }),
);

matchesRouter.post(
  '/matches/:id/ask',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { id } = idParam.parse(req.params);
    const body = askSchema.parse(req.body);

    const decision = await askLimiter.check(`${id}:${req.user!.id}`);
    if (!decision.allowed) {
      throw tooManyRequests('Too many questions: 10 per minute.', {
        retryAfterMs: decision.retryAfterMs,
      });
    }

    const result = await askMatch(id, body.question);
    res.json({ answer: result.answer, tool: result.tool, source: result.source });
  }),
);

matchesRouter.post(
  '/matches/:id/simulate',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { id } = idParam.parse(req.params);
    const body = simulateSchema.parse(req.body);

    const match = await Match.findById(id).lean();
    if (!match) throw notFound(`Match ${id} does not exist.`);
    if (id !== simulator.matchId) {
      throw badRequest(`Only ${simulator.matchId} is driven by the simulator.`);
    }

    switch (body.action) {
      case 'start':
        simulator.start();
        break;
      case 'pause':
        simulator.pause();
        break;
      case 'reset':
        await simulator.reset();
        break;
      case 'speed':
        if (body.intervalMs === undefined) {
          throw badRequest('`intervalMs` is required for the speed action.');
        }
        simulator.setSpeed(body.intervalMs);
        break;
    }

    res.json({
      simulator: {
        matchId: simulator.matchId,
        running: simulator.isRunning,
        intervalMs: simulator.ballIntervalMs,
        cycle: simulator.currentCycle,
        action: body.action,
      },
    });
  }),
);
