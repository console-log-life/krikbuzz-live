import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../util/async.js';
import { requireAuth } from '../middleware/auth.js';
import {
  createLeague,
  getLeague,
  joinLeague,
  leagueLeaderboard,
  leagueView,
  listLeagues,
  loadLeagueForMember,
  removeMember,
  renameLeague,
} from '../services/leagueService.js';
import {
  MAX_LEAGUE_NAME,
  MIN_LEAGUE_NAME,
  isLeagueCode,
  normaliseCode,
} from '../core/leagueCodes.js';
import { env } from '../config/env.js';

export const leaguesRouter: Router = Router();

const nameSchema = z.object({
  name: z
    .string()
    .trim()
    .min(MIN_LEAGUE_NAME, 'A league needs a name.')
    .max(MAX_LEAGUE_NAME, `A league name cannot exceed ${MAX_LEAGUE_NAME} characters.`),
});

const codeSchema = z.object({
  code: z.string().refine(isLeagueCode, { message: 'A join code is six characters.' }),
});

const idParam = z.object({ id: z.string().trim().min(1).max(64) });
const memberParam = idParam.extend({ userId: z.string().trim().min(1).max(64) });
const matchQuery = z.object({ matchId: z.string().trim().min(1).max(64).optional() });

/** Every league route is for signed-in fans; membership is checked per league. */
leaguesRouter.use('/leagues', requireAuth);

leaguesRouter.post(
  '/leagues',
  asyncHandler(async (req, res) => {
    const { name } = nameSchema.parse(req.body);
    const user = req.user!;
    const league = await createLeague(user.id, user.name, name);
    res.status(201).json({ league });
  }),
);

leaguesRouter.post(
  '/leagues/join',
  asyncHandler(async (req, res) => {
    const { code } = codeSchema.parse(req.body);
    const user = req.user!;
    const league = await joinLeague(user.id, user.name, normaliseCode(code));
    res.json({ league });
  }),
);

leaguesRouter.get(
  '/leagues',
  asyncHandler(async (req, res) => {
    res.json({ leagues: await listLeagues(req.user!.id) });
  }),
);

leaguesRouter.get(
  '/leagues/:id',
  asyncHandler(async (req, res) => {
    const { id } = idParam.parse(req.params);
    res.json(await getLeague(id, req.user!.id));
  }),
);

leaguesRouter.get(
  '/leagues/:id/leaderboard',
  asyncHandler(async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { matchId } = matchQuery.parse(req.query);
    const user = req.user!;
    const league = await loadLeagueForMember(id, user.id);
    const leaderboard = await leagueLeaderboard(league, matchId ?? env.demoMatchId);
    res.json({ league: leagueView(league, user.id), leaderboard });
  }),
);

leaguesRouter.patch(
  '/leagues/:id',
  asyncHandler(async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { name } = nameSchema.parse(req.body);
    res.json({ league: await renameLeague(id, req.user!.id, name) });
  }),
);

/** Leaving. The owner leaving hands the league to whoever joined first. */
leaguesRouter.delete(
  '/leagues/:id/members/me',
  asyncHandler(async (req, res) => {
    const { id } = idParam.parse(req.params);
    const user = req.user!;
    res.json(await removeMember(id, user.id, user.id));
  }),
);

leaguesRouter.delete(
  '/leagues/:id/members/:userId',
  asyncHandler(async (req, res) => {
    const { id, userId } = memberParam.parse(req.params);
    res.json(await removeMember(id, req.user!.id, userId));
  }),
);
