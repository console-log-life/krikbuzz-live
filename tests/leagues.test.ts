import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { Types } from 'mongoose';
import { createApp } from '../src/app.js';
import { clearDb, closeTestDb, useTestDb } from './helpers/db.js';
import { bearer, makeUser, type TestUser } from './helpers/auth.js';
import { TEST_MATCH_ID, seedBalls, seedMatch } from './helpers/match.js';
import {
  CODE_ALPHABET,
  CODE_LENGTH,
  MAX_LEAGUES_PER_FAN,
  MAX_LEAGUE_MEMBERS,
  generateCode,
  isLeagueCode,
  normaliseCode,
} from '../src/core/leagueCodes.js';
import { League } from '../src/models/league.js';
import { Prediction } from '../src/models/prediction.js';
import { getLeaderboard, scoreOver } from '../src/services/predictionService.js';
import { publishLeagueLeaderboards } from '../src/services/leagueBroadcast.js';
import { hub } from '../src/ws/hub.js';

let app: Express;

beforeAll(async () => {
  await useTestDb();
  app = createApp();
});

afterAll(async () => {
  hub.closeAll();
  await closeTestDb();
});

beforeEach(async () => {
  await clearDb();
  hub.closeAll();
  await seedMatch();
});

const create = (token: string, name: string) =>
  request(app).post('/api/leagues').set('Authorization', bearer(token)).send({ name });

const join = (token: string, code: string) =>
  request(app).post('/api/leagues/join').set('Authorization', bearer(token)).send({ code });

describe('join codes', () => {
  it('leaves out every character that can be misread', () => {
    for (const character of ['0', 'O', '1', 'I']) {
      expect(CODE_ALPHABET.includes(character)).toBe(false);
    }
    expect(CODE_ALPHABET).toHaveLength(32);
  });

  it('generates six characters from that alphabet', () => {
    for (let i = 0; i < 200; i += 1) {
      const code = generateCode();
      expect(code).toHaveLength(CODE_LENGTH);
      expect([...code].every((character) => CODE_ALPHABET.includes(character))).toBe(true);
    }
    // Deterministic with a fixed source of randomness.
    expect(generateCode(() => 0)).toBe('AAAAAA');
  });

  it('forgives case, spaces and dashes', () => {
    expect(normaliseCode(' ab c-d2 3 ')).toBe('ABCD23');
    expect(isLeagueCode('abcd23')).toBe(true);
    expect(isLeagueCode('ABC-D23')).toBe(true);
    expect(isLeagueCode('ABCD2')).toBe(false);
    expect(isLeagueCode('ABCD2O')).toBe(false);
    expect(isLeagueCode(123456)).toBe(false);
  });
});

describe('creating and joining', () => {
  it('creates a league with the owner as its first member', async () => {
    const owner = await makeUser('fan', 'Asha');
    const response = await create(owner.token, 'Hostel Block C');

    expect(response.status).toBe(201);
    expect(response.body.league).toMatchObject({
      name: 'Hostel Block C',
      memberCount: 1,
      isOwner: true,
    });
    expect(isLeagueCode(response.body.league.code)).toBe(true);
  });

  it('needs a token', async () => {
    const response = await request(app).post('/api/leagues').send({ name: 'Nope' });
    expect(response.status).toBe(401);
  });

  it('validates the name', async () => {
    const owner = await makeUser();
    expect((await create(owner.token, '')).status).toBe(400);
    expect((await create(owner.token, 'x'.repeat(41))).status).toBe(400);
    expect((await create(owner.token, 'x'.repeat(40))).status).toBe(201);
  });

  it('lets a friend join with the code', async () => {
    const owner = await makeUser('fan', 'Asha');
    const friend = await makeUser('fan', 'Bilal');
    const { body } = await create(owner.token, 'Office');

    const response = await join(friend.token, body.league.code.toLowerCase());
    expect(response.status).toBe(200);
    expect(response.body.league.memberCount).toBe(2);
    expect(response.body.league.isOwner).toBe(false);

    const mine = await request(app).get('/api/leagues').set('Authorization', bearer(friend.token));
    expect(mine.body.leagues).toHaveLength(1);
  });

  it('refuses a second join from the same fan', async () => {
    const owner = await makeUser();
    const friend = await makeUser();
    const { body } = await create(owner.token, 'Office');

    await join(friend.token, body.league.code);
    const again = await join(friend.token, body.league.code);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('already_member');
  });

  it('answers 404 for a code that belongs to no league', async () => {
    const fan = await makeUser();
    const response = await join(fan.token, 'ZZZZZZ');
    expect(response.status).toBe(404);
  });

  it('answers 400 for a code that is not a code', async () => {
    const fan = await makeUser();
    expect((await join(fan.token, 'nope')).status).toBe(400);
  });

  it('holds at most fifty members', async () => {
    const owner = await makeUser();
    const { body } = await create(owner.token, 'Big one');

    // Fill it directly: 49 more members alongside the owner.
    await League.updateOne(
      { _id: body.league.id },
      {
        $push: {
          members: {
            $each: Array.from({ length: MAX_LEAGUE_MEMBERS - 1 }, (_, i) => ({
              userId: new Types.ObjectId(),
              userName: `Filler ${i}`,
              joinedAt: new Date(),
            })),
          },
        },
      },
    );

    const latecomer = await makeUser();
    const response = await join(latecomer.token, body.league.code);
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('league_full');
  });

  it('lets a fan be in ten leagues and no more', async () => {
    const fan = await makeUser();
    for (let i = 0; i < MAX_LEAGUES_PER_FAN; i += 1) {
      expect((await create(fan.token, `League ${i}`)).status).toBe(201);
    }
    const eleventh = await create(fan.token, 'One too many');
    expect(eleventh.status).toBe(409);
    expect(eleventh.body.error.code).toBe('league_limit_reached');

    // And joining someone else's is refused for the same reason.
    const other = await makeUser();
    const { body } = await create(other.token, 'Theirs');
    const response = await join(fan.token, body.league.code);
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('league_limit_reached');
  });
});

describe('membership', () => {
  it('keeps a non-member out of the league and its leaderboard', async () => {
    const owner = await makeUser();
    const stranger = await makeUser();
    const { body } = await create(owner.token, 'Private');

    const board = await request(app)
      .get(`/api/leagues/${body.league.id}/leaderboard?matchId=${TEST_MATCH_ID}`)
      .set('Authorization', bearer(stranger.token));
    expect(board.status).toBe(403);

    const detail = await request(app)
      .get(`/api/leagues/${body.league.id}`)
      .set('Authorization', bearer(stranger.token));
    expect(detail.status).toBe(403);
  });

  it('answers 404 for a league that does not exist', async () => {
    const fan = await makeUser();
    const response = await request(app)
      .get(`/api/leagues/${new Types.ObjectId().toString()}`)
      .set('Authorization', bearer(fan.token));
    expect(response.status).toBe(404);
  });

  it('lets a member leave', async () => {
    const owner = await makeUser();
    const friend = await makeUser();
    const { body } = await create(owner.token, 'Office');
    await join(friend.token, body.league.code);

    const response = await request(app)
      .delete(`/api/leagues/${body.league.id}/members/me`)
      .set('Authorization', bearer(friend.token));
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ removed: true, deleted: false });

    const mine = await request(app).get('/api/leagues').set('Authorization', bearer(friend.token));
    expect(mine.body.leagues).toHaveLength(0);
  });

  it('hands the league on when the owner leaves, and deletes an empty one', async () => {
    const owner = await makeUser('fan', 'Asha');
    const friend = await makeUser('fan', 'Bilal');
    const { body } = await create(owner.token, 'Office');
    await join(friend.token, body.league.code);

    await request(app)
      .delete(`/api/leagues/${body.league.id}/members/me`)
      .set('Authorization', bearer(owner.token));

    const after = await request(app)
      .get(`/api/leagues/${body.league.id}`)
      .set('Authorization', bearer(friend.token));
    expect(after.body.league.isOwner).toBe(true);
    expect(after.body.league.ownerName).toBe('Bilal');

    // The last member leaving takes the league with them.
    const last = await request(app)
      .delete(`/api/leagues/${body.league.id}/members/me`)
      .set('Authorization', bearer(friend.token));
    expect(last.body).toEqual({ removed: true, deleted: true });
    expect(await League.countDocuments({})).toBe(0);
  });

  it('lets the owner rename the league and remove a member, and nobody else', async () => {
    const owner = await makeUser();
    const friend = await makeUser();
    const stranger = await makeUser();
    const { body } = await create(owner.token, 'Office');
    await join(friend.token, body.league.code);

    const renamedByFriend = await request(app)
      .patch(`/api/leagues/${body.league.id}`)
      .set('Authorization', bearer(friend.token))
      .send({ name: 'Mine now' });
    expect(renamedByFriend.status).toBe(403);

    const renamed = await request(app)
      .patch(`/api/leagues/${body.league.id}`)
      .set('Authorization', bearer(owner.token))
      .send({ name: 'Office XI' });
    expect(renamed.body.league.name).toBe('Office XI');

    const removedByStranger = await request(app)
      .delete(`/api/leagues/${body.league.id}/members/${friend.id}`)
      .set('Authorization', bearer(stranger.token));
    expect(removedByStranger.status).toBe(403);

    const removed = await request(app)
      .delete(`/api/leagues/${body.league.id}/members/${friend.id}`)
      .set('Authorization', bearer(owner.token));
    expect(removed.body).toEqual({ removed: true, deleted: false });
  });
});

/** Two fans predicting the same over, one right and one wrong. */
async function predictAndScore(right: TestUser, wrong: TestUser): Promise<void> {
  await Prediction.create([
    { matchId: TEST_MATCH_ID, cycle: 1, userId: new Types.ObjectId(right.id), userName: right.name, innings: 1, over: 0, bucket: '6-10' },
    { matchId: TEST_MATCH_ID, cycle: 1, userId: new Types.ObjectId(wrong.id), userName: wrong.name, innings: 1, over: 0, bucket: '0-5' },
  ]);
  await seedBalls(
    Array.from({ length: 6 }, (_, i) => ({ seq: i + 1, over: 0, ballInOver: i + 1, runsBat: 2 })),
  );
  // 12 runs in the over: the 11+ bucket, so 6-10 is adjacent and 0-5 is not.
  await scoreOver(TEST_MATCH_ID, 1, 1, 0);
}

describe('the league leaderboard', () => {
  it('gives a fan the same points as the main leaderboard', async () => {
    const owner = await makeUser('fan', 'Asha');
    const friend = await makeUser('fan', 'Bilal');
    const { body } = await create(owner.token, 'Office');
    await join(friend.token, body.league.code);
    await predictAndScore(owner, friend);

    const main = await getLeaderboard(TEST_MATCH_ID);
    const league = await request(app)
      .get(`/api/leagues/${body.league.id}/leaderboard?matchId=${TEST_MATCH_ID}`)
      .set('Authorization', bearer(owner.token));

    expect(league.status).toBe(200);
    for (const row of league.body.leaderboard) {
      const mainRow = main.find((entry) => entry.userId === row.userId);
      expect(row.points).toBe(mainRow?.points);
      expect(row.predictions).toBe(mainRow?.predictions);
    }
    expect(league.body.leaderboard.map((row: { userName: string }) => row.userName)).toEqual([
      'Asha',
      'Bilal',
    ]);
  });

  it('counts only its own members', async () => {
    const owner = await makeUser('fan', 'Asha');
    const outsider = await makeUser('fan', 'Chhavi');
    const { body } = await create(owner.token, 'Just me');
    await predictAndScore(owner, outsider);

    const league = await request(app)
      .get(`/api/leagues/${body.league.id}/leaderboard?matchId=${TEST_MATCH_ID}`)
      .set('Authorization', bearer(owner.token));

    expect(league.body.leaderboard).toHaveLength(1);
    expect(league.body.leaderboard[0].userName).toBe('Asha');
    // The main board still has both.
    expect(await getLeaderboard(TEST_MATCH_ID)).toHaveLength(2);
  });
});

describe('the live push', () => {
  function fakeSocket() {
    const sent: string[] = [];
    return {
      readyState: 1,
      send: (data: unknown) => sent.push(String(data)),
      close: () => undefined,
      terminate: () => undefined,
      sent,
      types: () => sent.map((raw) => (JSON.parse(raw) as { type: string }).type),
    };
  }

  it('reaches connected members and nobody else', async () => {
    const owner = await makeUser('fan', 'Asha');
    const friend = await makeUser('fan', 'Bilal');
    const stranger = await makeUser('fan', 'Chhavi');
    const { body } = await create(owner.token, 'Office');
    await join(friend.token, body.league.code);
    await predictAndScore(owner, friend);

    const memberSocket = fakeSocket();
    const strangerSocket = fakeSocket();
    const anonymousSocket = fakeSocket();
    const member = hub.register(memberSocket as never, TEST_MATCH_ID, 0, { userId: owner.id });
    const outsider = hub.register(strangerSocket as never, TEST_MATCH_ID, 0, {
      userId: stranger.id,
    });
    const anonymous = hub.register(anonymousSocket as never, TEST_MATCH_ID, 0);
    for (const client of [member, outsider, anonymous]) hub.goLive(client, []);

    const published = await publishLeagueLeaderboards(TEST_MATCH_ID);
    expect(published).toBe(1);

    const received = memberSocket.sent
      .map((raw) => JSON.parse(raw) as { type: string; leagueId?: string; entries?: unknown[] })
      .filter((message) => message.type === 'league_leaderboard');
    expect(received).toHaveLength(1);
    expect(received[0]!.leagueId).toBe(body.league.id);
    expect(received[0]!.entries).toHaveLength(2);

    expect(strangerSocket.types()).not.toContain('league_leaderboard');
    expect(anonymousSocket.types()).not.toContain('league_leaderboard');
  });

  it('carries the standings only, not the list of who it was sent to', async () => {
    const owner = await makeUser('fan', 'Asha');
    // A member who has not predicted: in the league, absent from its standings.
    const quiet = await makeUser('fan', 'Bilal');
    const { body } = await create(owner.token, 'Office');
    await join(quiet.token, body.league.code);
    await predictAndScore(owner, await makeUser('fan', 'Chhavi'));

    const socket = fakeSocket();
    const client = hub.register(socket as never, TEST_MATCH_ID, 0, { userId: quiet.id });
    hub.goLive(client, []);
    await publishLeagueLeaderboards(TEST_MATCH_ID);

    const message = socket.sent.find((raw) => raw.includes('league_leaderboard'));
    expect(message).toBeTruthy();
    // The addressing travels in the envelope, so the quiet member's own id is
    // nowhere in what any client receives.
    expect(JSON.parse(message as string)).not.toHaveProperty('recipients');
    expect(message).not.toContain(quiet.id);
    expect(message).not.toContain('Bilal');
    // And an outsider's points are not in a league they are not in.
    expect(message).not.toContain('Chhavi');
  });

  it('publishes nothing when no over has been scored', async () => {
    const owner = await makeUser();
    await create(owner.token, 'Office');
    expect(await publishLeagueLeaderboards(TEST_MATCH_ID)).toBe(0);
  });
});
