// Ranked v2 server functions for the site's pages: the leaderboard, player
// profiles, match pages, and the admin tools (seasons, map pools, settings,
// disputes, rank fixes, bans).
//
// Before the cutover (the first season's start) every public read answers
// as if ranked didn't exist — except to the admin, who can preview it all.
// Client-imported (for the RPC stubs): export server functions only.

import { createServerFn } from '@tanstack/react-start';
import { sql } from './db';
import { loadSessionPlayer, requireAdmin } from './player';
import {
  hasDatabase,
  loadSettings,
  queueSize,
  rankedState,
  rankedTx,
  seasonView,
  type RankedPlayerRow,
} from './ranked/core';
import { applyResult, loadMatch } from './ranked/match';
import { leaderboard, profile, siteMatch } from './ranked/read';
import { checkSeason, placementCapLabel, type Season } from '../lib/ranked/season';
import { settingsProblems, parseSettings, type RankedSettings } from '../lib/ranked/settings';
import { isTierId, parseRankLabel, type TierId } from '../lib/ranked/tiers';
import type {
  LeaderboardEntry,
  RankedProfileView,
  RankedStatusView,
  SeasonView,
  SiteMatchView,
} from '../lib/ranked/types';

async function viewer(): Promise<{ isAdmin: boolean }> {
  const me = await loadSessionPlayer().catch(() => null);
  return { isAdmin: !!me?.isAdmin };
}

// Whether this viewer may see ranked v2 at all.
async function visible(): Promise<{ ok: boolean; isAdmin: boolean }> {
  const [state, v] = await Promise.all([rankedState(sql()), viewer()]);
  return { ok: state.launched || v.isAdmin, isAdmin: v.isAdmin };
}

// ---- public reads -------------------------------------------------------------------

export const rankedStatus = createServerFn().handler(async (): Promise<RankedStatusView> => {
  if (!hasDatabase()) {
    return { launched: false, open: false, season: null, nextSeason: null, inQueue: 0, canPreview: false };
  }
  const [state, v] = await Promise.all([rankedState(sql()), viewer()]);
  const show = state.launched || v.isAdmin;
  return {
    launched: state.launched,
    open: show && state.active !== null,
    season: show && state.current ? seasonView(state.current) : null,
    nextSeason: show && state.next ? seasonView(state.next) : null,
    inQueue: show ? await queueSize(sql()) : 0,
    canPreview: v.isAdmin,
  };
});

export const rankedLeaderboard = createServerFn()
  .validator((data: unknown): { seasonId: number | null; tier: TierId | null } => {
    const d = (data ?? {}) as { seasonId?: unknown; tier?: unknown };
    return {
      seasonId: typeof d.seasonId === 'number' && Number.isInteger(d.seasonId) ? d.seasonId : null,
      tier: isTierId(d.tier) ? d.tier : null,
    };
  })
  .handler(
    async ({
      data,
    }): Promise<{ season: SeasonView | null; seasons: SeasonView[]; entries: LeaderboardEntry[] } | null> => {
      if (!(await visible()).ok) return null;
      const state = await rankedState(sql());
      const started = state.seasons.filter(
        (s) => Date.parse(s.startsAt) <= Date.now() || state.launched === false,
      );
      const season =
        (data.seasonId ? state.seasons.find((s) => s.id === data.seasonId) : state.current) ?? null;
      return {
        season: season ? seasonView(season) : null,
        seasons: started.map(seasonView).reverse(),
        entries: season ? await leaderboard(season.id, data.tier) : [],
      };
    },
  );

export const rankedProfile = createServerFn()
  .validator((data: unknown): { steamId: string } => {
    const steamId = (data as { steamId?: unknown } | null)?.steamId;
    if (typeof steamId !== 'string' || !/^\d{17}$/.test(steamId)) throw new Error('steamId required');
    return { steamId };
  })
  .handler(async ({ data }): Promise<RankedProfileView | null> => {
    if (!(await visible()).ok) return null;
    return profile(data.steamId);
  });

export const rankedMatch = createServerFn()
  .validator((data: unknown): { matchId: string } => {
    const matchId = (data as { matchId?: unknown } | null)?.matchId;
    if (typeof matchId !== 'string' || !/^[0-9a-f-]{36}$/.test(matchId)) throw new Error('matchId required');
    return { matchId };
  })
  .handler(async ({ data }): Promise<SiteMatchView | null> => {
    if (!(await visible()).ok) return null;
    return siteMatch(data.matchId);
  });

// ---- admin --------------------------------------------------------------------------------

export interface AdminSeason extends SeasonView {
  resetStrength: number;
  placementCap: string;
  decayDays: number;
  maps: { name: string; path: string; enabled: boolean }[];
  players: number;
  matches: number;
}

export interface AdminBan {
  steamId: string;
  name: string;
  reason: string | null;
  until: string | null;
}

export interface AdminRanked {
  launched: boolean;
  seasons: AdminSeason[];
  settings: RankedSettings;
  disputes: SiteMatchView[];
  open: SiteMatchView[];
  recent: SiteMatchView[];
  bans: AdminBan[];
}

export const adminRanked = createServerFn({ method: 'POST' }).handler(async (): Promise<AdminRanked> => {
  await requireAdmin();
  const db = sql();
  const state = await rankedState(db);
  const maps = await db<{ season_id: number; name: string; path: string; enabled: boolean }[]>`
    select season_id, name, path, enabled from ranked_season_maps order by name`;
  const counts = await db<{ season_id: number; players: number; matches: number }[]>`
    select s.id as season_id,
           (select count(*)::int from ranked_players p where p.season_id = s.id) as players,
           (select count(*)::int from ranked_matches m where m.season_id = s.id) as matches
    from ranked_seasons s`;
  const ids = async (where: string) =>
    (
      await db.unsafe<{ id: string }[]>(
        `select id from ranked_matches where ${where} order by created_at desc limit 25`,
      )
    ).map((r) => r.id);
  // One at a time: a handful of rows, and it keeps to one pooled connection.
  const load = async (list: string[]) => {
    const out: SiteMatchView[] = [];
    for (const id of list) {
      const m = await siteMatch(id);
      if (m) out.push(m);
    }
    return out;
  };
  const bans = await db<{ steam_id: string; name: string; reason: string | null; until: Date | null }[]>`
    select p.steam_id, coalesce(p.display_name, p.persona_name) as name, b.reason, b.until
    from ranked_bans b join players p on p.id = b.player_id
    where b.until is null or b.until > now() order by b.created_at desc`;

  return {
    launched: state.launched,
    seasons: state.seasons
      .map((s: Season) => {
        const c = counts.find((x) => x.season_id === s.id);
        return {
          ...seasonView(s),
          resetStrength: s.resetStrength,
          placementCap: placementCapLabel(s.placementCapStep),
          decayDays: s.decayDays,
          maps: maps
            .filter((m) => m.season_id === s.id)
            .map(({ name, path, enabled }) => ({ name, path, enabled })),
          players: c?.players ?? 0,
          matches: c?.matches ?? 0,
        };
      })
      .reverse(),
    settings: await loadSettings(db),
    disputes: await load(await ids(`phase = 'disputed'`)),
    open: await load(
      await ids(`phase in ('accept', 'lobby', 'joining', 'launching', 'playing', 'reporting')`),
    ),
    recent: await load(await ids(`phase in ('completed', 'voided', 'cancelled')`)),
    bans: bans.map((b) => ({
      steamId: b.steam_id,
      name: b.name,
      reason: b.reason,
      until: b.until?.toISOString() ?? null,
    })),
  };
});

export const adminSeasonSave = createServerFn({ method: 'POST' })
  .validator((data: unknown) => data as Record<string, unknown>)
  .handler(async ({ data }): Promise<{ problems: string[] }> => {
    await requireAdmin();
    const id = typeof data.id === 'number' ? data.id : null;
    return rankedTx(async (tx) => {
      const state = await rankedState(tx);
      const checked = checkSeason(data, state.seasons, id);
      if ('problems' in checked) return { problems: checked.problems };
      const s = checked.ok;
      if (id !== null) {
        const existing = state.seasons.find((x) => x.id === id);
        if (!existing) return { problems: ['No such season.'] };
        // A season that has started keeps its start: moving it would rewrite history.
        if (Date.parse(existing.startsAt) <= Date.now() && existing.startsAt !== s.startsAt) {
          return { problems: ['This season has started; its start time can no longer change.'] };
        }
        await tx`
          update ranked_seasons set name = ${s.name}, starts_at = ${s.startsAt}, ends_at = ${s.endsAt},
            reset_strength = ${s.resetStrength}, placement_games = ${s.placementGames},
            placement_cap_step = ${s.placementCapStep}, decay_days = ${s.decayDays}, min_build = ${s.minBuild}
          where id = ${id}`;
      } else {
        await tx`
          insert into ranked_seasons (name, starts_at, ends_at, reset_strength, placement_games,
                                      placement_cap_step, decay_days, min_build)
          values (${s.name}, ${s.startsAt}, ${s.endsAt}, ${s.resetStrength}, ${s.placementGames},
                  ${s.placementCapStep}, ${s.decayDays}, ${s.minBuild})`;
      }
      return { problems: [] };
    }, 'admin season save');
  });

export const adminSeasonDelete = createServerFn({ method: 'POST' })
  .validator((data: unknown): { id: number } => {
    const id = (data as { id?: unknown } | null)?.id;
    if (typeof id !== 'number') throw new Error('id required');
    return { id };
  })
  .handler(async ({ data }): Promise<{ problems: string[] }> => {
    await requireAdmin();
    return rankedTx(async (tx) => {
      const [s] = await tx<{ starts_at: Date }[]>`select starts_at from ranked_seasons where id = ${data.id}`;
      if (!s) return { problems: ['No such season.'] };
      if (s.starts_at.getTime() <= Date.now())
        return { problems: ['A season that has started cannot be deleted.'] };
      await tx`delete from ranked_seasons where id = ${data.id}`;
      return { problems: [] };
    }, 'admin season delete');
  });

const mapInput = (data: unknown) => {
  const d = (data ?? {}) as Record<string, unknown>;
  if (typeof d.seasonId !== 'number') throw new Error('seasonId required');
  const name = typeof d.name === 'string' ? d.name.trim().slice(0, 80) : '';
  if (!name) throw new Error('name required');
  const path = typeof d.path === 'string' ? d.path.trim().replace(/\\/g, '/').slice(0, 200) : '';
  return { seasonId: d.seasonId, name, path, enabled: d.enabled !== false };
};

export const adminSeasonMapSave = createServerFn({ method: 'POST' })
  .validator(mapInput)
  .handler(async ({ data }): Promise<{ problems: string[] }> => {
    await requireAdmin();
    if (!/\.sanmap$/i.test(data.path))
      return { problems: ['Path must be the game’s .sanmap path, e.g. Maps/X/X.sanmap.'] };
    await sql()`
      insert into ranked_season_maps (season_id, name, path, enabled)
      values (${data.seasonId}, ${data.name}, ${data.path}, ${data.enabled})
      on conflict (season_id, name) do update set path = excluded.path, enabled = excluded.enabled`;
    return { problems: [] };
  });

export const adminSeasonMapDelete = createServerFn({ method: 'POST' })
  .validator(mapInput)
  .handler(async ({ data }): Promise<void> => {
    await requireAdmin();
    await sql()`delete from ranked_season_maps where season_id = ${data.seasonId} and name = ${data.name}`;
  });

// Copies a season's map pool into another (the usual way to start a new season).
export const adminSeasonCopyMaps = createServerFn({ method: 'POST' })
  .validator((data: unknown): { from: number; to: number } => {
    const d = (data ?? {}) as { from?: unknown; to?: unknown };
    if (typeof d.from !== 'number' || typeof d.to !== 'number') throw new Error('from and to required');
    return { from: d.from, to: d.to };
  })
  .handler(async ({ data }): Promise<void> => {
    await requireAdmin();
    await sql()`
      insert into ranked_season_maps (season_id, name, path, enabled)
      select ${data.to}, name, path, enabled from ranked_season_maps where season_id = ${data.from}
      on conflict (season_id, name) do nothing`;
  });

export const adminSettingsSave = createServerFn({ method: 'POST' })
  .validator((data: unknown) => data)
  .handler(async ({ data }): Promise<{ problems: string[] }> => {
    await requireAdmin();
    const problems = settingsProblems(data);
    if (problems.length > 0) return { problems };
    await sql()`update ranked_settings set config = ${sql().json(parseSettings(data) as never)}, updated_at = now() where id`;
    return { problems: [] };
  });

// Rules on a disputed (or stuck) match: a winner applies the result as if
// both players had reported it; null voids it.
export const adminRankedSettle = createServerFn({ method: 'POST' })
  .validator((data: unknown): { matchId: string; winnerSteamId: string | null } => {
    const d = (data ?? {}) as { matchId?: unknown; winnerSteamId?: unknown };
    if (typeof d.matchId !== 'string') throw new Error('matchId required');
    const w = d.winnerSteamId;
    if (w !== null && (typeof w !== 'string' || !/^\d{17}$/.test(w)))
      throw new Error('winnerSteamId must be a Steam id or null');
    return { matchId: d.matchId, winnerSteamId: w };
  })
  .handler(async ({ data }): Promise<{ problems: string[] }> => {
    await requireAdmin();
    return rankedTx(async (tx) => {
      const m = await loadMatch(tx, data.matchId);
      if (!m) return { problems: ['No such match.'] };
      if (['completed', 'voided', 'cancelled'].includes(m.match.phase)) {
        return { problems: ['That match is already settled. Fix ranks with “Set rank” instead.'] };
      }
      if (data.winnerSteamId === null) {
        await tx`
          update ranked_matches set phase = 'voided', reason = 'admin', settled_by = 'admin', settled_at = now(), deadline = null
          where id = ${data.matchId}`;
        return { problems: [] };
      }
      const winner = m.players.find((p) => p.steam_id === data.winnerSteamId);
      if (!winner) return { problems: ['That player is not in this match.'] };
      await applyResult(tx, m, winner.player_id, 'admin', await loadSettings(tx), Date.now());
      return { problems: [] };
    }, 'admin ranked settle');
  });

// A manual fix to a player's visible rank this season (MMR untouched).
export const adminSetRank = createServerFn({ method: 'POST' })
  .validator((data: unknown): { seasonId: number; steamId: string; label: string; lp: number } => {
    const d = (data ?? {}) as Record<string, unknown>;
    if (typeof d.seasonId !== 'number' || typeof d.steamId !== 'string' || typeof d.label !== 'string') {
      throw new Error('seasonId, steamId and label required');
    }
    const lp = typeof d.lp === 'number' && Number.isInteger(d.lp) && d.lp >= 0 ? d.lp : 0;
    return { seasonId: d.seasonId, steamId: d.steamId.trim(), label: d.label, lp };
  })
  .handler(async ({ data }): Promise<{ problems: string[] }> => {
    await requireAdmin();
    const rank = parseRankLabel(data.label);
    if (!rank) return { problems: ['Rank must look like "Paladin II" or "Titan".'] };
    if (rank.tier !== 'titan' && data.lp > 99) return { problems: ['LP is 0–99 below Titan.'] };
    const rows = await sql()<RankedPlayerRow[]>`
      update ranked_players rp set tier = ${rank.tier}, division = ${rank.division}, lp = ${data.lp}
      from players p
      where p.id = rp.player_id and p.steam_id = ${data.steamId} and rp.season_id = ${data.seasonId}
      returning rp.*`;
    if (rows.length === 0)
      return { problems: ['That player has no row this season (they have not queued yet).'] };
    return { problems: [] };
  });

export const adminRankedBan = createServerFn({ method: 'POST' })
  .validator(
    (data: unknown): { steamId: string; reason: string | null; days: number | null; lift: boolean } => {
      const d = (data ?? {}) as Record<string, unknown>;
      if (typeof d.steamId !== 'string' || !/^\d{17}$/.test(d.steamId.trim()))
        throw new Error('steamId required');
      return {
        steamId: d.steamId.trim(),
        reason: typeof d.reason === 'string' && d.reason.trim() ? d.reason.trim().slice(0, 200) : null,
        days: typeof d.days === 'number' && d.days > 0 ? d.days : null,
        lift: d.lift === true,
      };
    },
  )
  .handler(async ({ data }): Promise<{ problems: string[] }> => {
    const me = await requireAdmin();
    const [p] = await sql()<{ id: string }[]>`select id from players where steam_id = ${data.steamId}`;
    if (!p) return { problems: ['No player with that Steam id.'] };
    if (data.lift) {
      await sql()`delete from ranked_bans where player_id = ${p.id}`;
      return { problems: [] };
    }
    const until = data.days ? new Date(Date.now() + data.days * 86_400_000) : null;
    await sql()`
      insert into ranked_bans (player_id, reason, until, created_by) values (${p.id}, ${data.reason}, ${until}, ${me.playerId})
      on conflict (player_id) do update set reason = excluded.reason, until = excluded.until,
        created_by = excluded.created_by, created_at = now()`;
    await sql()`delete from ranked_queue where player_id = ${p.id}`;
    return { problems: [] };
  });
