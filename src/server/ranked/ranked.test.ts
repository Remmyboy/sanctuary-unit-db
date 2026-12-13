// Ranked v2 server code against a real (in-memory) Postgres: every
// migration applied to PGlite, served over the wire protocol so the site's
// own postgres.js client and transactions run exactly as in production.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const migrationsDir = join(process.cwd(), 'supabase', 'migrations');

let pg: PGlite;
let server: PGLiteSocketServer;
let db: typeof import('../db');
let q: typeof import('./queue');
let mt: typeof import('./match');
let rd: typeof import('./read');
let gl: typeof import('./global');
let core: typeof import('./core');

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
  db = await import('../db');
  q = await import('./queue');
  mt = await import('./match');
  rd = await import('./read');
  gl = await import('./global');
  core = await import('./core');
}, 60_000);

afterAll(async () => {
  await db?.sql().end({ timeout: 1 });
  await server?.stop();
  await pg?.close();
});

beforeEach(async () => {
  await pg.exec(`
    truncate ranked_seasons, ranked_queue, ranked_dodges, ranked_bans, global_ratings, global_games cascade;
    truncate players cascade;
    update ranked_settings set config = '{}';`);
});

let steamIds = 0;
async function player(): Promise<{ id: string; steamId: string }> {
  const steamId = `7656119700000${String(++steamIds).padStart(4, '0')}`;
  const { rows } = await pg.query<{ id: string }>(
    `insert into players (steam_id, persona_name) values ($1, $2) returning id`,
    [steamId, `p${steamIds}`],
  );
  return { id: rows[0].id, steamId };
}

async function season(
  opts: { placementGames?: number; startsInDays?: number; minBuild?: number | null } = {},
) {
  const start = Date.now() + (opts.startsInDays ?? -1) * 86_400_000;
  const { rows } = await pg.query<{ id: number }>(
    `insert into ranked_seasons (name, starts_at, ends_at, placement_games, min_build)
     values ('S', $1, $2, $3, $4) returning id`,
    [new Date(start), new Date(start + 90 * 86_400_000), opts.placementGames ?? 5, opts.minBuild ?? null],
  );
  await pg.query(
    `insert into ranked_season_maps (season_id, name, path) values ($1, 'Map', 'Maps/M/M.sanmap')`,
    [rows[0].id],
  );
  return rows[0].id;
}

const join_ = (id: string, buildId = 100) =>
  q.queueAction(id, 'join', { faction: 'Random', buildId, region: null });

async function matched(a: string, b: string): Promise<string> {
  await join_(a);
  const s = await join_(b);
  if ('error' in s) throw new Error(s.error);
  expect(s.state).toBe('match');
  return s.match!.id;
}

async function playThrough(
  a: { id: string; steamId: string },
  b: { id: string; steamId: string },
  winner = a,
) {
  const id = await matched(a.id, b.id);
  await core.rankedTx((tx) => mt.accept(tx, id, a.id, true));
  await core.rankedTx((tx) => mt.accept(tx, id, b.id, true));
  const m = await core.rankedTx((tx) => mt.loadMatch(tx, id));
  const host = m!.match.host_player_id;
  const guest = host === a.id ? b.id : a.id;
  expect(await core.rankedTx((tx) => mt.postLobby(tx, id, host, 'L1'))).toBeNull();
  expect(await core.rankedTx((tx) => mt.postEvent(tx, id, guest, 'joined', null))).toBeNull();
  await core.rankedTx((tx) => mt.postEvent(tx, id, host, 'started', null));
  await core.rankedTx((tx) => mt.postEvent(tx, id, guest, 'started', null));
  const r = {
    winnerSteamId: winner.steamId,
    durationS: 900,
    endReason: 'commander_killed' as const,
    checksum: 'ab',
    buildId: 100,
  };
  await core.rankedTx((tx) => mt.postReport(tx, id, a.id, r));
  await core.rankedTx((tx) => mt.postReport(tx, id, b.id, r));
  return id;
}

describe('ranked v2', () => {
  it('refuses to queue before the first season', async () => {
    await season({ startsInDays: 3 });
    const a = await player();
    const s = await join_(a.id);
    expect('error' in s && s.error).toBe('ranked_not_open');
    expect((await q.statusView()).launched).toBe(false);
  });

  it('freezes the legacy ladder queue at the cutover', async () => {
    const legacy = await import('../queue');
    const a = await player();
    await season({ startsInDays: 1 });
    expect(await core.legacyLadderClosed()).toBe(false);
    await season({ startsInDays: -100 });
    expect(await core.legacyLadderClosed()).toBe(true);
    await expect(legacy.joinQueue(a.id, '1v1', ['EDA'], null)).rejects.toThrow(core.LEGACY_CLOSED_MESSAGE);
  });

  it('plays a match from queue to result', async () => {
    await season();
    const a = await player();
    const b = await player();
    const id = await playThrough(a, b);
    const view = await rd.siteMatch(id);
    expect(view?.phase).toBe('completed');
    expect(view?.players.find((p) => p.steamId === a.steamId)?.outcome).toBe('win');
    expect(view?.players.every((p) => p.placementNo === 1)).toBe(true);

    const card = await rd.rankCard(a.id);
    expect(card.rank?.placed).toBe(false);
    expect(card.rank?.placementsLeft).toBe(4);
    expect(card.rank?.wins).toBe(1);
    expect(card.global.games).toBe(1);
    expect(card.global.rating).toBeGreaterThan(1000);
  });

  it('places after the placement games, then moves LP', async () => {
    await season({ placementGames: 2 });
    // New players' MMR moves fast; let the same two keep pairing.
    await pg.query(`update ranked_settings set config = '{"searchStart": 2000, "searchMax": 3000}'`);
    const a = await player();
    const b = await player();
    await playThrough(a, b);
    await playThrough(a, b);
    const placed = await rd.rankCard(a.id);
    expect(placed.rank?.placed).toBe(true);
    expect(placed.rank?.label).toBeTruthy();
    const lpBefore = placed.rank!.lp!;
    const id = await playThrough(a, b);
    const after = await rd.rankCard(a.id);
    const me = (await rd.siteMatch(id))!.players.find((p) => p.steamId === a.steamId)!;
    expect(me.lpDelta).toBeGreaterThan(0);
    expect(after.rank!.lp! !== lpBefore || after.rank!.label !== placed.rank!.label).toBe(true);
    expect(after.rank?.position).toBe(1);
    const board = await rd.leaderboard(placed.season!.id, null);
    expect(board.map((e) => e.steamId)).toEqual([a.steamId, b.steamId]);
  });

  it('holds a poll open until a match is found', async () => {
    process.env.RANKED_DEV_LOGIN = '1';
    const mm = await import('../mm');
    const { Route } = await import('../../routes/api.v2.ranked.queue');
    const post = (
      Route.options as unknown as {
        server: { handlers: { POST: (ctx: { request: Request }) => Promise<Response> } };
      }
    ).server.handlers.POST;
    await season();
    const a = (await mm.mintDevSession('76561197000099001', 'A'))!;
    const b = await player();
    const call = async (body: unknown) => {
      const res = await post({
        request: new Request('http://x/api/v2/ranked/queue', {
          method: 'POST',
          headers: { authorization: `Bearer ${a.token}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      });
      return (await res.json()) as { state: string; stateKey: string; pollMs: number };
    };

    const joined = await call({ action: 'join', faction: 'Random', buildId: 100 });
    expect(joined.state).toBe('queued');
    expect(joined.pollMs).toBe(0);

    // Unchanged state: the poll is held, and wakes when the opponent joins.
    const started = Date.now();
    const held = call({ action: 'poll', since: joined.stateKey });
    await new Promise((r) => setTimeout(r, 300));
    await join_(b.id);
    const woke = await held;
    expect(woke.state).toBe('match');
    expect(woke.stateKey).not.toBe(joined.stateKey);
    expect(Date.now() - started).toBeLessThan(5000);

    // Long-polling off: answered at once, with the pause to take instead.
    await pg.query(`update ranked_settings set config = '{"longPollS":0,"pollMs":3000}'`);
    const plain = await call({ action: 'poll', since: woke.stateKey });
    expect(plain.stateKey).toBe(woke.stateKey);
    expect(plain.pollMs).toBe(3000);
  });

  it('holds the first report until the other one settles the match', async () => {
    process.env.RANKED_DEV_LOGIN = '1';
    const mm = await import('../mm');
    const { Route } = await import('../../routes/api.v2.ranked.match.$id_.report');
    const post = (
      Route.options as unknown as {
        server: {
          handlers: { POST: (ctx: { request: Request; params: { id: string } }) => Promise<Response> };
        };
      }
    ).server.handlers.POST;
    await season();
    const s = (await mm.mintDevSession('76561197000099002', 'A'))!;
    const a = { id: s.player.playerId, steamId: s.player.steamId };
    const b = await player();
    const report = {
      winnerSteamId: a.steamId,
      durationS: 900,
      endReason: 'commander_killed' as const,
      checksum: 'ab',
    };
    const playing = async (b: { id: string }) => {
      const id = await matched(a.id, b.id);
      await core.rankedTx((tx) => mt.accept(tx, id, a.id, true));
      await core.rankedTx((tx) => mt.accept(tx, id, b.id, true));
      const m = await core.rankedTx((tx) => mt.loadMatch(tx, id));
      const host = m!.match.host_player_id;
      const guest = host === a.id ? b.id : a.id;
      await core.rankedTx((tx) => mt.postLobby(tx, id, host, 'L1'));
      await core.rankedTx((tx) => mt.postEvent(tx, id, guest, 'joined', null));
      await core.rankedTx((tx) => mt.postEvent(tx, id, host, 'started', null));
      await core.rankedTx((tx) => mt.postEvent(tx, id, guest, 'started', null));
      return id;
    };
    const send = async (id: string) => {
      const res = await post({
        params: { id },
        request: new Request(`http://x/api/v2/ranked/match/${id}/report`, {
          method: 'POST',
          headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/json' },
          body: JSON.stringify(report),
        }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as { match: { phase: string; result: unknown }; stateKey: string };
    };

    // The other report lands while A's is held: A gets the settled match.
    const id = await playing(b);
    const held = send(id);
    await new Promise((r) => setTimeout(r, 300));
    await core.rankedTx((tx) => mt.postReport(tx, id, b.id, { ...report, buildId: null }));
    const settled = await held;
    expect(settled.match.phase).toBe('completed');
    expect(settled.match.result).not.toBeNull();

    // No other report: the hold runs out and A gets "reporting". (A wide
    // search range: the win moved A's MMR away from a new opponent's.)
    await pg.query(`update ranked_settings set config = '{"reportHoldS":1,"searchStart":2000}'`);
    const id2 = await playing(await player());
    const started = Date.now();
    const lone = await send(id2);
    expect(lone.match.phase).toBe('reporting');
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
  });

  it('a decline is a dodge and requeues the other player', async () => {
    await season();
    const a = await player();
    const b = await player();
    const id = await matched(a.id, b.id);
    await core.rankedTx((tx) => mt.accept(tx, id, a.id, false));
    const sb = await q.queueAction(b.id, 'poll', null);
    expect('state' in sb && sb.state).toBe('queued');
    expect('match' in sb && sb.match?.phase).toBe('cancelled');
    expect('match' in sb && sb.match?.reason).toBe('declined');
    const [d] = (
      await pg.query<{ offenses: number }>(`select offenses from ranked_dodges where player_id = $1`, [a.id])
    ).rows;
    expect(d.offenses).toBe(1);
  });

  it('times out the accept check', async () => {
    await season();
    const a = await player();
    const b = await player();
    const id = await matched(a.id, b.id);
    await core.rankedTx((tx) => mt.accept(tx, id, a.id, true));
    await db.transaction((tx) => mt.tick(tx, Date.now() + 11_000));
    const m = await rd.siteMatch(id);
    expect(m?.phase).toBe('cancelled');
    expect(m?.reason).toBe('accept_timeout');
    const { rows } = await pg.query(`select player_id from ranked_queue`);
    expect(rows).toHaveLength(1); // a went back in; b took the dodge
  });

  it('settles disagreeing reports as a dispute, a lone claim after the window', async () => {
    await season();
    const a = await player();
    const b = await player();
    const go = async () => {
      const id = await matched(a.id, b.id);
      await core.rankedTx((tx) => mt.accept(tx, id, a.id, true));
      await core.rankedTx((tx) => mt.accept(tx, id, b.id, true));
      await pg.query(`update ranked_matches set phase = 'playing', started_at = now() where id = $1`, [id]);
      return id;
    };
    const rep = (w: string) => ({
      winnerSteamId: w,
      durationS: 600,
      endReason: 'commander_killed' as const,
      checksum: null,
      buildId: 100,
    });

    const disputed = await go();
    await core.rankedTx((tx) => mt.postReport(tx, disputed, a.id, rep(a.steamId)));
    await core.rankedTx((tx) => mt.postReport(tx, disputed, b.id, rep(b.steamId)));
    expect((await rd.siteMatch(disputed))?.phase).toBe('disputed');

    const lone = await go();
    await core.rankedTx((tx) => mt.postReport(tx, lone, a.id, rep(a.steamId)));
    expect((await rd.siteMatch(lone))?.phase).toBe('reporting');
    await db.transaction((tx) => mt.tick(tx, Date.now() + 16 * 60_000));
    expect((await rd.siteMatch(lone))?.phase).toBe('completed');
  });

  it('refuses builds under the season minimum and matches only the same build', async () => {
    await season({ minBuild: 50 });
    const a = await player();
    const b = await player();
    const old = await join_(a.id, 10);
    expect('error' in old && old.error).toBe('build_too_old');
    await join_(a.id, 100);
    const other = await join_(b.id, 101);
    expect('state' in other && other.state).toBe('queued');
  });

  it('rates a global game once two teams agree', async () => {
    const ps = await Promise.all([player(), player(), player(), player()]);
    const report = {
      gameId: '0f8c7a2e-1111-4111-8111-111111111111',
      buildId: 1,
      durationS: 900,
      teams: [
        { team: 1, place: 1, players: [ps[0].steamId, ps[1].steamId] },
        { team: 2, place: 2, players: [ps[2].steamId, ps[3].steamId] },
      ],
      hasAi: false,
      gameplayMods: false,
      victory: 'standard',
    };
    expect(await gl.reportGlobalGame({ playerId: ps[0].id, steamId: ps[0].steamId }, report)).toEqual({
      status: 'pending',
      reason: null,
    });
    expect(await gl.reportGlobalGame({ playerId: ps[1].id, steamId: ps[1].steamId }, report)).toEqual({
      status: 'pending',
      reason: null,
    });
    expect(await gl.reportGlobalGame({ playerId: ps[2].id, steamId: ps[2].steamId }, report)).toEqual({
      status: 'rated',
      reason: null,
    });
    const ratings = await gl.lookupGlobal(ps.map((p) => p.steamId));
    expect(ratings[0].rating).toBeGreaterThan(ratings[2].rating);
    expect(ratings.every((r) => r.games === 1)).toBe(true);
    const stranger = await player();
    expect(await gl.reportGlobalGame({ playerId: stranger.id, steamId: stranger.steamId }, report)).toBe(
      'not_a_player',
    );
  });
});
