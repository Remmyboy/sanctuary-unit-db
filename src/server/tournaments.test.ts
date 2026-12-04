// The tournament server code against a real (in-memory) Postgres: every
// migration applied to PGlite, served over the wire protocol so the site's
// own postgres.js client and transactions run exactly as in production.
// Nothing here touches a real database.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Me } from '../lib/ladder-types';

const migrationsDir = join(process.cwd(), 'supabase', 'migrations');

let pg: PGlite;
let server: PGLiteSocketServer;
let t: typeof import('./tournaments');
let db: typeof import('./db');

beforeAll(async () => {
  pg = await PGlite.create();
  for (const name of readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort()) {
    await pg.exec(readFileSync(join(migrationsDir, name), 'utf8'));
  }
  server = new PGLiteSocketServer({ db: pg, port: 0, host: '127.0.0.1' });
  await server.start();
  const port = (server as unknown as { server: { address(): { port: number } } }).server.address().port;
  process.env.DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${port}/postgres`;
  db = await import('./db');
  t = await import('./tournaments');
}, 60_000);

afterAll(async () => {
  await db?.sql().end({ timeout: 1 });
  await server?.stop();
  await pg?.close();
});

let steamIds = 0;
async function player(opts: { host?: boolean; profile?: boolean; rating?: number } = {}): Promise<Me> {
  const steamId = `7656119900000${String(++steamIds).padStart(4, '0')}`;
  const { rows } = await pg.query<{ id: string }>(
    `insert into players (steam_id, persona_name, is_host, discord_handle, timezone)
     values ($1, $2, $3, $4, $5) returning id`,
    [
      steamId,
      `player${steamIds}`,
      opts.host ?? false,
      opts.profile === false ? null : `player${steamIds}`,
      opts.profile === false ? null : 'Europe/London',
    ],
  );
  if (opts.rating !== undefined) {
    await pg.query(
      `insert into player_ratings (player_id, mode, rating, games_played) values ($1, '1v1', $2, 5)`,
      [rows[0].id, opts.rating],
    );
  }
  return {
    playerId: rows[0].id,
    steamId,
    personaName: `player${steamIds}`,
    avatarUrl: null,
    isAdmin: false,
    isHost: opts.host ?? false,
    openMatchId: null,
  };
}

const official = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ officialMap: `Map ${i + 1}`, mapVersionId: null }));

// Sets up every round of the stage being seeded: best of 1, one map.
async function setUpRounds(host: Me, id: string, bestOf = 1) {
  const view = (await t.loadTournament(id, host))!;
  const stage = view.stages.find((s) => s.status === 'seeding') ?? view.stages[0];
  const { stageRounds } = await import('../lib/tournament/stage');
  const count = stage.seeds?.length ?? view.players;
  for (const r of stageRounds(stage.format, stage.settings, count)) {
    await t.setRound(host, id, stage.id, { ...r, bestOf, deadline: null, maps: official(bestOf) });
  }
  return stage;
}

// Records a series the way the reporting flow will: the match goes final,
// its games are stored and rated, then the stage re-syncs.
async function decide(id: string, matchId: string, winner: string, games = 1) {
  const { rows } = await pg.query<{ player_a: string; player_b: string; stage_id: string }>(
    `select player_a, player_b, stage_id from tournament_matches where id = $1`,
    [matchId],
  );
  const m = rows[0];
  await pg.query(
    `update tournament_matches set state = 'final', winner_id = $2, a_games = $3, b_games = $4, decided_by = 'players'
     where id = $1`,
    [matchId, winner, winner === m.player_a ? games : 0, winner === m.player_b ? games : 0],
  );
  for (let g = 1; g <= games; g++) {
    await pg.query(`insert into tournament_games (match_id, game_no, winner_id) values ($1, $2, $3)`, [
      matchId,
      g,
      winner,
    ]);
    await pg.query(`select apply_tournament_game($1, $2)`, [matchId, g]);
  }
  return t.withTournament(id, (tx, row) => t.syncStageRows(tx, row, m.stage_id));
}

const tournamentRating = async (playerId: string) =>
  (
    await pg.query<{ rating: number; games_played: number }>(
      `select rating, games_played from player_ratings where player_id = $1 and mode = 'tournament'`,
      [playerId],
    )
  ).rows[0] ?? null;

describe('a single-elimination tournament, start to finish', () => {
  it('runs draft → signups → seeding → active → finished, with an override on the way', async () => {
    const host = await player({ host: true });
    const { id, slug } = await t.createTournament(host, 'Winter Cup');
    expect(slug).toBe('winter-cup');

    // Drafts are the director's alone.
    const stranger = await player();
    expect(await t.loadTournament(id, stranger)).toBeNull();
    expect((await t.loadTournament(id, host))!.status).toBe('draft');
    await expect(t.moveTournament(stranger, id, 'open-signups')).rejects.toThrow(/director/);

    await t.updateDetails(host, id, {
      title: 'Winter Cup',
      description: { type: 'doc', content: [] },
      streamUrl: null,
      startsAt: null,
      signupCap: 4,
      checkinEnabled: false,
      checkinOpensAt: null,
      checkinClosesAt: null,
    });
    await expect(t.signUp(stranger, id)).rejects.toThrow(/closed/);
    await t.moveTournament(host, id, 'open-signups');

    // A profile (Discord handle + timezone) is required.
    const noProfile = await player({ profile: false });
    await expect(t.signUp(noProfile, id)).rejects.toThrow(/Discord/);

    const ps = await Promise.all([1500, 1400, 1300, 1200, 1100].map((rating) => player({ rating })));
    const statuses = [];
    for (const p of ps) statuses.push(await t.signUp(p, id));
    expect(statuses).toEqual(['registered', 'registered', 'registered', 'registered', 'waitlisted']);

    // A withdrawal promotes the waitlist.
    await t.withdraw(ps[1], id);
    let view = (await t.loadTournament(id, host))!;
    expect(view.entries.find((e) => e.player.id === ps[4].playerId)!.status).toBe('registered');
    expect(view.players).toBe(4);

    await t.moveTournament(host, id, 'close-signups');
    view = (await t.loadTournament(id, host))!;
    expect(view.status).toBe('seeding');
    // Seeded by rating: 1500, 1300, 1200, 1100.
    const seeded = view.entries.filter((e) => e.status === 'registered').sort((a, b) => a.seed! - b.seed!);
    expect(seeded.map((e) => e.player.id)).toEqual([ps[0], ps[2], ps[3], ps[4]].map((p) => p.playerId));

    // Rounds must be set up before starting.
    await expect(t.startStage(host, id)).rejects.toThrow(/Set up every round/);
    await setUpRounds(host, id);
    // Director swaps seeds 3 and 4.
    await t.setSeeds(
      host,
      id,
      [ps[0], ps[2], ps[4], ps[3]].map((p) => p.playerId),
    );
    await t.startStage(host, id);

    view = (await t.loadTournament(id, host))!;
    expect(view.status).toBe('active');
    const ready = view.stages[0].matches.filter((m) => m.state === 'ready');
    expect(ready.map((m) => [m.key, m.a!.id, m.b!.id])).toEqual([
      ['W1-1', ps[0].playerId, ps[3].playerId],
      ['W1-2', ps[2].playerId, ps[4].playerId],
    ]);

    // Favourites win the semis; the final opens.
    const [semi1, semi2] = ready;
    await decide(id, semi1.id, ps[0].playerId);
    await decide(id, semi2.id, ps[2].playerId);
    view = (await t.loadTournament(id, host))!;
    let final = view.stages[0].matches.find((m) => m.key === 'W2-1')!;
    expect([final.state, final.a!.id, final.b!.id]).toEqual(['ready', ps[0].playerId, ps[2].playerId]);
    expect((await tournamentRating(ps[0].playerId))!.games_played).toBe(1);

    await decide(id, final.id, ps[0].playerId);
    view = (await t.loadTournament(id, host))!;
    expect(view.status).toBe('finished');
    expect(view.stages[0].status).toBe('complete');
    expect(view.stages[0].tables[0][0]).toBe(ps[0].playerId);

    // Override: the director gives semi 1 to the underdog. The final is
    // reset, its rated game reversed, and the tournament is live again.
    const ratingBefore = await tournamentRating(ps[2].playerId);
    await pg.query(`select revert_tournament_game($1, 1)`, [semi1.id]);
    await pg.query(`delete from tournament_games where match_id = $1`, [semi1.id]);
    const outcome = await decide(id, semi1.id, ps[3].playerId);
    expect(outcome.reset).toEqual(['W2-1']);
    view = (await t.loadTournament(id, host))!;
    final = view.stages[0].matches.find((m) => m.key === 'W2-1')!;
    expect([final.state, final.a!.id, final.b!.id]).toEqual(['ready', ps[3].playerId, ps[2].playerId]);
    expect(view.status).toBe('active');
    // ps[2] lost the final, which no longer counts: one game fewer.
    expect((await tournamentRating(ps[2].playerId))!.games_played).toBe(ratingBefore!.games_played - 1);
  }, 60_000);
});

describe('removing a player mid-tournament', () => {
  it('turns their open match into a forfeit', async () => {
    const host = await player({ host: true });
    const { id } = await t.createTournament(host, 'Forfeit Cup');
    await t.moveTournament(host, id, 'open-signups');
    const ps = await Promise.all([0, 1, 2, 3].map(() => player()));
    for (const p of ps) await t.signUp(p, id);
    await t.moveTournament(host, id, 'close-signups');
    await setUpRounds(host, id);
    await t.startStage(host, id);

    // Players can't withdraw themselves once it's running.
    await expect(t.withdraw(ps[0], id)).rejects.toThrow(/director/);

    const view = (await t.loadTournament(id, host))!;
    const victim = view.stages[0].matches.find((m) => m.key === 'W1-1')!.b!.id;
    await t.directorRemovePlayer(host, id, victim);
    const after = (await t.loadTournament(id, host))!;
    const m = after.stages[0].matches.find((x) => x.key === 'W1-1')!;
    expect(m.state).toBe('forfeit');
    expect(m.winnerId).toBe(m.a!.id);
  }, 60_000);
});

describe('check-in', () => {
  it('opens and closes on the clock, dropping no-shows and promoting checked-in waitlisters', async () => {
    const host = await player({ host: true });
    const { id } = await t.createTournament(host, 'Check-in Cup');
    const soon = new Date(Date.now() + 60 * 60 * 1000);
    await t.updateDetails(host, id, {
      title: 'Check-in Cup',
      description: null,
      streamUrl: null,
      startsAt: null,
      signupCap: 3,
      checkinEnabled: true,
      checkinOpensAt: soon,
      checkinClosesAt: new Date(soon.getTime() + 60 * 60 * 1000),
    });
    await t.moveTournament(host, id, 'open-signups');
    const ps = await Promise.all([0, 1, 2, 3].map(() => player()));
    for (const p of ps) await t.signUp(p, id); // three in, one waitlisted
    await expect(t.checkIn(ps[0], id)).rejects.toThrow(/not open/);

    // Check-in opens (pretend the clock moved).
    await pg.query(`update tournaments set checkin_opens_at = now() - interval '1 minute' where id = $1`, [
      id,
    ]);
    expect((await t.loadTournament(id, null))!.status).toBe('checkin');
    await t.checkIn(ps[0], id);
    await t.checkIn(ps[1], id);
    await t.checkIn(ps[3], id); // the waitlisted player

    // Check-in closes: ps[2] is dropped, ps[3] takes the place.
    await pg.query(`update tournaments set checkin_closes_at = now() - interval '1 second' where id = $1`, [
      id,
    ]);
    const view = (await t.loadTournament(id, host))!;
    expect(view.status).toBe('seeding');
    const status = (p: Me) => view.entries.find((e) => e.player.id === p.playerId)!.status;
    expect([status(ps[0]), status(ps[1]), status(ps[2]), status(ps[3])]).toEqual([
      'registered',
      'registered',
      'dropped',
      'registered',
    ]);
  }, 60_000);
});

describe('multi-stage: groups into a bracket', () => {
  it('advances the top two of each group, cross-seeded, into a seeded bracket', async () => {
    const host = await player({ host: true });
    const { id } = await t.createTournament(host, 'Two Stage Cup');
    await t.setStages(host, id, [
      { format: 'round_robin', settings: { groups: 2, advance: 2, bestOf: 1 } },
      { format: 'single', settings: { bestOf: 1 } },
    ]);
    await t.moveTournament(host, id, 'open-signups');
    const ps = await Promise.all(
      [1800, 1700, 1600, 1500, 1400, 1300, 1200, 1100].map((rating) => player({ rating })),
    );
    for (const p of ps) await t.signUp(p, id);
    await t.moveTournament(host, id, 'close-signups');
    await setUpRounds(host, id);
    await t.startStage(host, id);

    let view = (await t.loadTournament(id, host))!;
    expect(view.stages[0].matches).toHaveLength(12);
    const rank = new Map(ps.map((p, i) => [p.playerId, i]));
    for (const m of view.stages[0].matches) {
      await decide(id, m.id, rank.get(m.a!.id)! < rank.get(m.b!.id)! ? m.a!.id : m.b!.id);
    }
    view = (await t.loadTournament(id, host))!;
    expect(view.stages[0].status).toBe('complete');
    expect(view.status).toBe('active'); // not the last stage

    await t.advanceStage(host, id);
    view = (await t.loadTournament(id, host))!;
    const next = view.stages[1];
    expect(next.status).toBe('seeding');
    // Group A: seeds 1,4,5,8 → 1800, 1500 advance. Group B: 2,3,6,7 → 1700, 1600.
    expect(next.seeds).toEqual([ps[0], ps[1], ps[3], ps[2]].map((p) => p.playerId));

    await setUpRounds(host, id);
    await t.startStage(host, id);
    view = (await t.loadTournament(id, host))!;
    const firstRound = view.stages[1].matches.filter((m) => m.state === 'ready');
    // A1 v B2, B1 v A2.
    expect(firstRound.map((m) => [m.a!.id, m.b!.id])).toEqual([
      [ps[0].playerId, ps[2].playerId],
      [ps[1].playerId, ps[3].playerId],
    ]);
  }, 60_000);
});

describe('guards', () => {
  it('only deletes drafts and only the director can', async () => {
    const host = await player({ host: true });
    const other = await player({ host: true });
    const { id } = await t.createTournament(host, 'Doomed Cup');
    await expect(t.deleteDraft(other, id)).rejects.toThrow(/director/);
    await t.moveTournament(host, id, 'open-signups');
    await expect(t.deleteDraft(host, id)).rejects.toThrow(/cancel/);
    await t.moveTournament(host, id, 'cancel');
    expect((await t.loadTournament(id, host))!.status).toBe('cancelled');
  });

  it('makes unique slugs', async () => {
    const host = await player({ host: true });
    const a = await t.createTournament(host, 'Same Name');
    const b = await t.createTournament(host, 'Same Name');
    expect([a.slug, b.slug]).toEqual(['same-name', 'same-name-2']);
  });

  it('rejects a round whose map count does not match its best-of', async () => {
    const host = await player({ host: true });
    const { id } = await t.createTournament(host, 'Map Cup');
    const view = (await t.loadTournament(id, host))!;
    await expect(
      t.setRound(host, id, view.stages[0].id, {
        side: 'winners',
        round: 1,
        bestOf: 3,
        deadline: null,
        maps: official(1),
      }),
    ).rejects.toThrow(/3 maps/);
  });
});
