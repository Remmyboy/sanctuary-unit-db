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
let tm: typeof import('./tournament-matches');
let td: typeof import('./tournament-director');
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
  tm = await import('./tournament-matches');
  td = await import('./tournament-director');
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
    tournamentMatches: 0,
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
      signupsCloseAt: null,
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
      signupsCloseAt: null,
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

describe('signup cutoff', () => {
  it('stops new signups at the cutoff but still lets players withdraw and check in', async () => {
    const host = await player({ host: true });
    const { id } = await t.createTournament(host, 'Cutoff Cup');
    const opens = new Date(Date.now() + 2 * 60 * 60 * 1000);
    await t.updateDetails(host, id, {
      title: 'Cutoff Cup',
      description: null,
      streamUrl: null,
      startsAt: null,
      signupCap: 2,
      signupsCloseAt: new Date(Date.now() + 60 * 60 * 1000),
      checkinEnabled: true,
      checkinOpensAt: opens,
      checkinClosesAt: new Date(opens.getTime() + 60 * 60 * 1000),
    });
    await t.moveTournament(host, id, 'open-signups');
    const [a, b, c, late] = await Promise.all([0, 1, 2, 3].map(() => player()));
    for (const p of [a, b, c]) await t.signUp(p, id); // c waitlisted
    expect((await t.loadTournament(id, late))!.me!.canSignUp).toBe(true);

    // The cutoff passes (pretend the clock moved).
    await pg.query(`update tournaments set signups_close_at = now() - interval '1 minute' where id = $1`, [
      id,
    ]);
    const view = (await t.loadTournament(id, late))!;
    expect(view.status).toBe('signups');
    expect(view.me!.canSignUp).toBe(false);
    await expect(t.signUp(late, id)).rejects.toThrow(/closed/);

    // Withdrawing still works, and still promotes the waitlist.
    await t.withdraw(b, id);
    const after = (await t.loadTournament(id, host))!;
    expect(after.entries.find((e) => e.player.id === c.playerId)!.status).toBe('registered');

    // Check-in opens as usual, and signups stay shut during it.
    await pg.query(`update tournaments set checkin_opens_at = now() - interval '1 second' where id = $1`, [
      id,
    ]);
    expect((await t.loadTournament(id, null))!.status).toBe('checkin');
    await t.checkIn(a, id);
    await expect(t.signUp(late, id)).rejects.toThrow(/closed/);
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

  it('lists open, past and own tournaments', async () => {
    const host = await player({ host: true });
    const { id } = await t.createTournament(host, 'Listed Cup');
    const open = async () => (await t.listTournaments('open', null)).map((x) => x.id);
    expect(await open()).not.toContain(id); // drafts aren't listed
    expect((await t.listTournaments('mine', host)).map((x) => x.id)).toEqual([id]);
    await t.moveTournament(host, id, 'open-signups');
    expect(await open()).toContain(id);
    expect((await t.listTournaments('past', null)).map((x) => x.id)).not.toContain(id);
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

// A four-player bracket, started, best of `bestOf`.
async function runningBracket(title: string, bestOf = 1) {
  const host = await player({ host: true });
  const { id } = await t.createTournament(host, title);
  await t.moveTournament(host, id, 'open-signups');
  const ps = await Promise.all([1500, 1400, 1300, 1200].map((rating) => player({ rating })));
  for (const p of ps) await t.signUp(p, id);
  await t.moveTournament(host, id, 'close-signups');
  await setUpRounds(host, id, bestOf);
  await t.startStage(host, id);
  const view = (await t.loadTournament(id, host))!;
  const semi = view.stages[0].matches.find((m) => m.key === 'W1-1')!;
  const byId = new Map(ps.map((p) => [p.playerId, p]));
  return { host, id, ps, semi, a: byId.get(semi.a!.id)!, b: byId.get(semi.b!.id)! };
}

describe('playing a match', () => {
  it('reports, confirms, rates and opens the next match', async () => {
    const { host, id, semi, a, b } = await runningBracket('Report Cup', 3);
    const stranger = await player();

    // Only the players (or the director) report, and the series must add up.
    await expect(tm.reportSeries(stranger, semi.id, [])).rejects.toThrow(/two players/);
    await expect(
      tm.reportSeries(a, semi.id, [{ winner: 'a', aFaction: null, bFaction: null }]),
    ).rejects.toThrow(/2 game wins/);

    const games = [
      { winner: 'a' as const, aFaction: 'EDA', bFaction: 'Guard' },
      { winner: 'b' as const, aFaction: 'EDA', bFaction: 'Guard' },
      { winner: 'a' as const, aFaction: 'Chosen', bFaction: 'Guard' },
    ];
    await tm.reportSeries(a, semi.id, games);
    let page = (await tm.loadMatch(b, semi.id))!;
    expect(page.match.state).toBe('reported');
    expect(page.games.map((g) => g.winnerId)).toEqual([a.playerId, b.playerId, a.playerId]);
    expect(page.me.canConfirm).toBe(true);
    expect((await tm.loadMatch(a, semi.id))!.me.canConfirm).toBe(false);
    // Nothing is rated until it's confirmed.
    expect(await tournamentRating(a.playerId)).toBeNull();

    // The reporter can't confirm their own report.
    await expect(tm.confirmReport(a, semi.id)).rejects.toThrow(/opponent/);
    await tm.confirmReport(b, semi.id);
    page = (await tm.loadMatch(stranger, semi.id))!;
    expect([page.match.state, page.match.winnerId, page.match.aGames, page.match.bGames]).toEqual([
      'final',
      a.playerId,
      2,
      1,
    ]);
    expect(page.decidedBy).toBe('players');
    // Outsiders don't see Discord handles or the thread.
    expect(page.a!.discordHandle).toBeNull();
    expect((await tournamentRating(a.playerId))!.games_played).toBe(3);

    const view = (await t.loadTournament(id, host))!;
    expect(view.stages[0].matches.find((m) => m.key === 'W2-1')!.a?.id).toBe(a.playerId);
  }, 60_000);

  it('handles a dispute, a re-report and the 24-hour auto-confirm', async () => {
    const { id, semi, a, b, host } = await runningBracket('Dispute Cup');
    await tm.reportSeries(a, semi.id, [{ winner: 'a', aFaction: null, bFaction: null }]);
    await tm.disputeReport(b, semi.id, 'I won that');
    let page = (await tm.loadMatch(a, semi.id))!;
    expect(page.match.state).toBe('disputed');
    expect(page.messages.at(-1)!.body).toBe('Disputed the reported result: I won that');

    // b reports their version; a doesn't answer for a day.
    await tm.reportSeries(b, semi.id, [{ winner: 'b', aFaction: null, bFaction: null }]);
    await pg.query(`update tournament_matches set reported_at = now() - interval '25 hours' where id = $1`, [
      semi.id,
    ]);
    page = (await tm.loadMatch(a, semi.id))!;
    expect(page.match.state).toBe('reported'); // reading a match alone doesn't move the clock
    await t.loadTournament(id, host); // a tournament read does
    page = (await tm.loadMatch(a, semi.id))!;
    expect([page.match.state, page.match.winnerId, page.decidedBy]).toEqual(['final', b.playerId, 'auto']);
  }, 60_000);

  it('lets the director settle a match outright', async () => {
    const { host, semi, b } = await runningBracket('Director Cup');
    await tm.reportSeries(host, semi.id, [{ winner: 'b', aFaction: null, bFaction: null }]);
    const page = (await tm.loadMatch(host, semi.id))!;
    expect([page.match.state, page.match.winnerId, page.decidedBy]).toEqual([
      'final',
      b.playerId,
      'director',
    ]);
  }, 60_000);

  it('schedules by offer and acceptance, and keeps the thread private', async () => {
    const { semi, a, b } = await runningBracket('Schedule Cup');
    const later = (h: number) => new Date(Date.now() + h * 3600_000);
    await expect(tm.proposeTimes(a, semi.id, [new Date(Date.now() - 60_000)])).rejects.toThrow(/future/);
    await tm.proposeTimes(a, semi.id, [later(2), later(4)]);
    let page = (await tm.loadMatch(b, semi.id))!;
    const offer = page.proposals.at(-1)!;
    expect(offer.slots).toHaveLength(2);
    await expect(tm.acceptTime(a, offer.id, new Date(offer.slots[0]))).rejects.toThrow(/opponent/);
    await expect(tm.acceptTime(b, offer.id, later(9))).rejects.toThrow(/offered/);
    await tm.acceptTime(b, offer.id, new Date(offer.slots[1]));
    page = (await tm.loadMatch(b, semi.id))!;
    expect(page.match.scheduledAt).toBe(offer.slots[1]);

    // A counter-offer replaces the open one.
    await tm.proposeTimes(b, semi.id, [later(6)]);
    await tm.proposeTimes(a, semi.id, [later(8)]);
    page = (await tm.loadMatch(a, semi.id))!;
    expect(page.proposals.filter((p) => p.status === 'open')).toHaveLength(1);

    await tm.postMessage(a, semi.id, 'gl hf');
    const stranger = await player();
    await expect(tm.postMessage(stranger, semi.id, 'hi')).rejects.toThrow(/two players/);
    expect((await tm.loadMatch(stranger, semi.id))!.messages).toEqual([]);
    const mine = (await tm.loadMatch(b, semi.id))!.messages.at(-1)!;
    expect(mine.body).toBe('gl hf');
    await expect(tm.deleteMessage(b, mine.id)).rejects.toThrow(/your message/);
    await tm.deleteMessage(a, mine.id);
    expect((await tm.loadMatch(b, semi.id))!.messages.at(-1)!.body).toBeNull();

    const open = await tm.myMatches(b);
    expect(open.map((m) => [m.matchId, m.waitingOnMe])).toEqual([[semi.id, 'schedule']]);
  }, 60_000);
});

describe('results', () => {
  it('gives final places and a profile history', async () => {
    const { host, id, ps } = await runningBracket('Places Cup');
    for (let i = 0; i < 3; i++) {
      const view = (await t.loadTournament(id, host))!;
      const m = view.stages[0].matches.find((x) => x.state === 'ready')!;
      await tm.reportSeries(host, m.id, [{ winner: 'a', aFaction: null, bFaction: null }]);
    }
    const view = (await t.loadTournament(id, host))!;
    expect(view.status).toBe('finished');
    expect(view.placements.map((p) => p.label)).toEqual(['1st', '2nd', '3rd–4th', '3rd–4th']);
    const history = await t.playerHistory(ps[0].playerId);
    expect(history[0]).toMatchObject({ title: 'Places Cup', status: 'finished', label: '1st', players: 4 });
  }, 60_000);
});

describe('director tools', () => {
  const one = (winner: 'a' | 'b') => [{ winner, aFaction: null, bFaction: null }];
  const matchState = async (id: string) =>
    (
      await pg.query<{
        state: string;
        winner_id: string | null;
        player_a: string | null;
        player_b: string | null;
      }>(`select state, winner_id, player_a, player_b from tournament_matches where id = $1`, [id])
    ).rows[0];

  it('previews an override, then applies it and undoes the later match', async () => {
    const { host, id, ps, semi, a, b } = await runningBracket('Override Cup');
    const stranger = await player();
    await tm.reportSeries(host, semi.id, one('a'));
    let view = (await t.loadTournament(id, host))!;
    const other = view.stages[0].matches.find((m) => m.key === 'W1-2')!;
    await tm.reportSeries(host, other.id, one('a'));
    view = (await t.loadTournament(id, host))!;
    const final = view.stages[0].matches.find((m) => m.key === 'W2-1')!;
    const c = ps.find((p) => p.playerId === final.b!.id)!;
    await tm.reportSeries(host, final.id, one('a'));
    expect(view.status).toBe('active');
    expect((await t.loadTournament(id, host))!.status).toBe('finished');
    const ratingA = (await tournamentRating(a.playerId))!;
    expect(ratingA.games_played).toBe(2);

    await expect(td.previewDecision(stranger, semi.id, { kind: 'walkover', winner: 'b' })).rejects.toThrow(
      /director/,
    );
    const preview = await td.previewDecision(host, semi.id, { kind: 'walkover', winner: 'b' });
    expect(preview.undone.map((u) => [u.matchId, u.state, u.winnerId])).toEqual([
      [final.id, 'final', a.playerId],
    ]);
    expect(preview.warnings.join(' ')).toMatch(/finished/);
    // The preview kept nothing.
    expect((await matchState(semi.id)).winner_id).toBe(a.playerId);
    expect((await tournamentRating(a.playerId))!.games_played).toBe(2);

    await td.decideMatch(host, semi.id, { kind: 'walkover', winner: 'b' });
    const semiNow = await matchState(semi.id);
    expect([semiNow.state, semiNow.winner_id]).toEqual(['final', b.playerId]);
    const finalNow = await matchState(final.id);
    expect([finalNow.state, finalNow.player_a, finalNow.player_b]).toEqual(['ready', b.playerId, c.playerId]);
    // Both of a's rated games are reversed; the walkover rates nothing.
    expect((await tournamentRating(a.playerId))!.games_played).toBe(0);
    expect(await tournamentRating(b.playerId)).toEqual({ rating: expect.any(Number), games_played: 0 });
    expect((await t.loadTournament(id, host))!.status).toBe('active');
  }, 60_000);

  it('overrides with a played result, sends a match back, and disqualifies both', async () => {
    const { host, id, semi, a, b } = await runningBracket('Override Two', 3);
    await tm.reportSeries(a, semi.id, [
      { winner: 'a', aFaction: null, bFaction: null },
      { winner: 'a', aFaction: null, bFaction: null },
    ]);
    await tm.confirmReport(b, semi.id);
    expect((await tournamentRating(a.playerId))!.games_played).toBe(2);

    await expect(
      td.decideMatch(host, semi.id, {
        kind: 'series',
        games: [{ winner: 'b', aFaction: null, bFaction: null }],
      }),
    ).rejects.toThrow(/2 game wins/);
    await td.decideMatch(host, semi.id, {
      kind: 'series',
      games: [
        { winner: 'b', aFaction: null, bFaction: null },
        { winner: 'a', aFaction: null, bFaction: null },
        { winner: 'b', aFaction: null, bFaction: null },
      ],
    });
    expect((await matchState(semi.id)).winner_id).toBe(b.playerId);
    expect((await tournamentRating(a.playerId))!.games_played).toBe(3);

    await td.decideMatch(host, semi.id, { kind: 'replay' });
    expect((await matchState(semi.id)).state).toBe('ready');
    expect((await tournamentRating(a.playerId))!.games_played).toBe(0);
    await expect(td.decideMatch(host, semi.id, { kind: 'replay' })).rejects.toThrow(/hasn’t been played/);

    await td.decideMatch(host, semi.id, { kind: 'double-dq' });
    const dq = await matchState(semi.id);
    expect([dq.state, dq.winner_id]).toEqual(['final', null]);
    // Nobody comes out of it: the other semi's winner gets a bye in the final.
    let view = (await t.loadTournament(id, host))!;
    const other = view.stages[0].matches.find((m) => m.key === 'W1-2')!;
    await tm.reportSeries(host, other.id, [
      { winner: 'a', aFaction: null, bFaction: null },
      { winner: 'a', aFaction: null, bFaction: null },
    ]);
    view = (await t.loadTournament(id, host))!;
    const final = view.stages[0].matches.find((m) => m.key === 'W2-1')!;
    expect([final.state, final.winnerId]).toEqual(['bye', other.a!.id]);
    expect(view.status).toBe('finished');
  }, 60_000);

  it('queues overdue, disputed and unscheduled matches, and extends deadlines', async () => {
    const { host, id, semi, a, b } = await runningBracket('Queue Cup');
    const view = (await t.loadTournament(id, host))!;
    const other = view.stages[0].matches.find((m) => m.key === 'W1-2')!;
    await expect(td.attentionQueue(a, id)).rejects.toThrow(/director/);
    expect(await td.attentionQueue(host, id)).toEqual([]);

    // Round 1 is due in a day: nobody has offered a time.
    await pg.query(
      `update tournament_rounds set deadline = now() + interval '1 day' where stage_id = $1 and round = 1`,
      [view.stages[0].id],
    );
    let queue = await td.attentionQueue(host, id);
    expect(queue.map((q) => q.reason)).toEqual(['unscheduled', 'unscheduled']);
    await tm.proposeTimes(a, semi.id, [new Date(Date.now() + 3600_000)]);
    queue = await td.attentionQueue(host, id);
    expect(queue.map((q) => q.matchId)).toEqual([other.id]);

    // Past the deadline; then a dispute on the other match.
    await pg.query(
      `update tournament_rounds set deadline = now() - interval '1 hour' where stage_id = $1 and round = 1`,
      [view.stages[0].id],
    );
    await tm.reportSeries(a, semi.id, one('a'));
    await tm.disputeReport(b, semi.id, 'no');
    queue = await td.attentionQueue(host, id);
    expect(queue.map((q) => [q.matchId, q.reason])).toEqual([
      [semi.id, 'disputed'],
      [other.id, 'overdue'],
    ]);
    expect(queue[0].label).toBe('Semi-finals');

    await expect(td.extendDeadline(host, other.id, new Date(Date.now() - 1000))).rejects.toThrow(/future/);
    await expect(td.extendDeadline(a, other.id, new Date(Date.now() + 5 * 86400_000))).rejects.toThrow(
      /director/,
    );
    await td.extendDeadline(host, other.id, new Date(Date.now() + 5 * 86400_000));
    queue = await td.attentionQueue(host, id);
    expect(queue.map((q) => q.matchId)).toEqual([semi.id]);
    const page = (await tm.loadMatch(host, other.id))!;
    expect(new Date(page.match.deadline!).getTime()).toBeGreaterThan(Date.now() + 4 * 86400_000);
  }, 60_000);
});

describe('tournament replays', () => {
  it('lists decided matches with replays, and nothing undecided', async () => {
    const { host, semi, a, b } = await runningBracket('Replay Cup', 3);
    const games = [
      { winner: 'a' as const, aFaction: null, bFaction: null },
      { winner: 'a' as const, aFaction: null, bFaction: null },
    ];
    await tm.reportSeries(a, semi.id, games);
    await pg.query(
      `update tournament_games set replay_key = 'k' || game_no, replay_status = 'ready', replay_name = 'g.sanreplay',
         replay_bytes = 1000
       where match_id = $1 and game_no = 2`,
      [semi.id],
    );
    const mine = <R extends { matchId: string }>(rows: R[]) => rows.filter((r) => r.matchId === semi.id);
    // Reported, not confirmed: not public yet.
    expect(mine((await tm.tournamentReplays(0)).rows)).toEqual([]);
    await tm.confirmReport(b, semi.id);
    const [row] = mine((await tm.tournamentReplays(0)).rows);
    expect(row.tournament.title).toBe('Replay Cup');
    expect(row.label).toBe('Semi-finals');
    expect([row.a.id, row.b.id]).toEqual([a.playerId, b.playerId]);
    expect(row.games).toEqual([{ gameNo: 2, mapName: 'Map 2', fileName: 'g.sanreplay', sizeBytes: 1000 }]);
    // The row says nothing about who won.
    expect(JSON.stringify(row)).not.toMatch(/winner/i);
    void host;
  }, 60_000);
});
