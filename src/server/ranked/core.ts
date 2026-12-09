// Ranked v2, server side: shared reads (settings, seasons, a player's season
// row) and the view builders. Server only. The rules themselves live in
// src/lib/ranked and are applied here and in match.ts.
//
// Every write path takes one advisory lock (`lockRanked`) for its
// transaction, so pairing, accepts, reports and the sweep never interleave.
// Ranked traffic is a few requests a second at most; one lock is simpler
// than reasoning about row-level races between them.

import { sql, transaction, type Tx } from '../db';
import { parseSettings, type RankedSettings } from '../../lib/ranked/settings';
import { activeSeason, nextSeason, rankedLaunched, type Season } from '../../lib/ranked/season';
import { GLICKO_DEFAULT, softReset } from '../../lib/ranked/glicko2';
import { rankFromMmr } from '../../lib/ranked/lp';
import { isTierId, rankLabel, rankSortKey, tierName, type Rank, type TierId } from '../../lib/ranked/tiers';
import { PROVISIONAL_GAMES, SKILL_DEFAULT, displayRating } from '../../lib/ranked/openskill';
import type { GlobalView, LockoutView, RankView, SeasonView } from '../../lib/ranked/types';

type Db = Tx | ReturnType<typeof sql>;

const LOCK_KEY = 735_102_019; // any constant; ranked v2's one advisory lock

export async function lockRanked(tx: Tx): Promise<void> {
  await tx`select pg_advisory_xact_lock(${LOCK_KEY})`;
}

export async function tryLockRanked(tx: Tx): Promise<boolean> {
  const [row] = await tx<{ ok: boolean }[]>`select pg_try_advisory_xact_lock(${LOCK_KEY}) as ok`;
  return row.ok;
}

export function rankedTx<T>(fn: (tx: Tx) => Promise<T>, label = 'ranked'): Promise<T> {
  return transaction(async (tx) => {
    await lockRanked(tx);
    return fn(tx);
  }, label);
}

// ---- settings and seasons ----------------------------------------------------

export async function loadSettings(db: Db): Promise<RankedSettings> {
  const [row] = await db<{ config: unknown }[]>`select config from ranked_settings where id`;
  return parseSettings(row?.config);
}

interface SeasonRow {
  id: number;
  name: string;
  starts_at: Date;
  ends_at: Date;
  reset_strength: number;
  placement_games: number;
  placement_cap_step: number;
  decay_days: number;
  min_build: string | null; // bigint
}

const toSeason = (r: SeasonRow): Season => ({
  id: r.id,
  name: r.name,
  startsAt: r.starts_at.toISOString(),
  endsAt: r.ends_at.toISOString(),
  resetStrength: r.reset_strength,
  placementGames: r.placement_games,
  placementCapStep: r.placement_cap_step,
  decayDays: r.decay_days,
  minBuild: r.min_build === null ? null : Number(r.min_build),
});

export async function loadSeasons(db: Db): Promise<Season[]> {
  const rows = await db<SeasonRow[]>`select * from ranked_seasons order by starts_at`;
  return rows.map(toSeason);
}

export const seasonView = (s: Season): SeasonView => ({
  id: s.id,
  name: s.name,
  startsAt: s.startsAt,
  endsAt: s.endsAt,
  minBuild: s.minBuild,
  placementGames: s.placementGames,
});

export interface RankedState {
  seasons: Season[];
  launched: boolean;
  active: Season | null;
  next: Season | null;
  // The running season, or failing that the most recent one that has ended.
  current: Season | null;
}

export async function rankedState(db: Db, nowMs = Date.now()): Promise<RankedState> {
  const seasons = await loadSeasons(db);
  const active = activeSeason(seasons, nowMs);
  const ended = seasons.filter((s) => Date.parse(s.endsAt) <= nowMs);
  return {
    seasons,
    launched: rankedLaunched(seasons, nowMs),
    active,
    next: nextSeason(seasons, nowMs),
    current: active ?? ended.at(-1) ?? null,
  };
}

// ---- a player's season row ----------------------------------------------------

export interface RankedPlayerRow {
  season_id: number;
  player_id: string;
  mmr: number;
  rd: number;
  vol: number;
  tier: string | null;
  division: number | null;
  lp: number | null;
  placements_played: number;
  protected_games: number;
  wins: number;
  losses: number;
  peak_tier: string | null;
  peak_division: number | null;
  peak_lp: number | null;
  last_played_at: Date | null;
  decay_applied_at: Date | null;
}

export const rowRank = (r: Pick<RankedPlayerRow, 'tier' | 'division' | 'lp'>): Rank | null =>
  r.tier && isTierId(r.tier) && r.lp !== null ? { tier: r.tier, division: r.division, lp: r.lp } : null;

// The player's row for the season, created on first use: MMR soft-reset
// from their most recent earlier season, or the Glicko default.
export async function ensureRankedPlayer(
  tx: Tx,
  season: Season,
  playerId: string,
  settings: RankedSettings,
): Promise<RankedPlayerRow> {
  const [have] = await tx<RankedPlayerRow[]>`
    select * from ranked_players where season_id = ${season.id} and player_id = ${playerId}`;
  if (have) return have;

  const [prev] = await tx<{ mmr: number; rd: number; vol: number }[]>`
    select rp.mmr, rp.rd, rp.vol from ranked_players rp join ranked_seasons s on s.id = rp.season_id
    where rp.player_id = ${playerId} and s.starts_at < ${season.startsAt}
    order by s.starts_at desc limit 1`;
  const g = prev
    ? softReset({ rating: prev.mmr, rd: prev.rd, vol: prev.vol }, season.resetStrength, settings.resetRd)
    : GLICKO_DEFAULT;
  // A season with no placements places on the spot.
  const placed =
    season.placementGames === 0 ? rankFromMmr(g.rating, settings, season.placementCapStep) : null;
  const [row] = await tx<RankedPlayerRow[]>`
    insert into ranked_players (season_id, player_id, mmr, rd, vol, tier, division, lp,
                                peak_tier, peak_division, peak_lp)
    values (${season.id}, ${playerId}, ${g.rating}, ${g.rd}, ${g.vol},
            ${placed?.tier ?? null}, ${placed?.division ?? null}, ${placed?.lp ?? null},
            ${placed?.tier ?? null}, ${placed?.division ?? null}, ${placed?.lp ?? null})
    on conflict (season_id, player_id) do update set mmr = ranked_players.mmr
    returning *`;
  return row;
}

// ---- views --------------------------------------------------------------------

export function rankView(r: RankedPlayerRow, season: Season, position: number | null): RankView {
  const rank = rowRank(r);
  return {
    tier: rank?.tier ?? null,
    tierName: rank ? tierName(rank.tier) : null,
    division: rank?.division ?? null,
    label: rank ? rankLabel(rank) : null,
    lp: rank?.lp ?? null,
    placed: rank !== null,
    placementsLeft: Math.max(0, season.placementGames - r.placements_played),
    wins: r.wins,
    losses: r.losses,
    position: rank ? position : null,
    protectedGames: r.protected_games,
  };
}

// 1-based leaderboard position: placed players ranked by tier/division/LP,
// ties broken by wins then by who got there first (fewer games).
export async function leaderboardPosition(
  db: Db,
  seasonId: number,
  r: RankedPlayerRow,
): Promise<number | null> {
  const rank = rowRank(r);
  if (!rank) return null;
  const rows = await db<
    { tier: TierId; division: number | null; lp: number; wins: number; losses: number }[]
  >`
    select tier, division, lp, wins, losses from ranked_players
    where season_id = ${seasonId} and tier is not null and player_id <> ${r.player_id}`;
  const mine = rankSortKey(rank);
  const ahead = rows.filter((o) => {
    const k = rankSortKey({ tier: o.tier, division: o.division, lp: o.lp });
    return k > mine || (k === mine && o.wins > r.wins);
  });
  return ahead.length + 1;
}

export async function globalView(db: Db, playerId: string): Promise<GlobalView> {
  const [g] = await db<{ mu: number; sigma: number; games: number }[]>`
    select mu, sigma, games from global_ratings where player_id = ${playerId}`;
  const skill = g ?? SKILL_DEFAULT;
  const games = g?.games ?? 0;
  return { rating: displayRating(skill), games, provisional: games < PROVISIONAL_GAMES };
}

export async function lockoutView(db: Db, playerId: string): Promise<LockoutView | null> {
  const [d] = await db<{ offenses: number; locked_until: Date | null }[]>`
    select offenses, locked_until from ranked_dodges where player_id = ${playerId}`;
  return d?.locked_until && d.locked_until.getTime() > Date.now()
    ? { until: d.locked_until.toISOString(), offenses: d.offenses }
    : null;
}

export async function rankedBan(
  db: Db,
  playerId: string,
): Promise<{ reason: string | null; until: Date | null } | null> {
  const [b] = await db<{ reason: string | null; until: Date | null }[]>`
    select reason, until from ranked_bans where player_id = ${playerId} and (until is null or until > now())`;
  return b ?? null;
}

export async function queueSize(db: Db): Promise<number> {
  const [row] = await db<{ n: number }[]>`select count(*)::int as n from ranked_queue`;
  return row.n;
}

// The legacy ladder freezes at the cutover: its queues stop taking joins
// (matches already open can still be reported and finished).
export const LEGACY_CLOSED_MESSAGE =
  'The ranked ladder has moved into the game: queue from the Ranked menu in Sanctuary.';

export async function legacyLadderClosed(nowMs = Date.now()): Promise<boolean> {
  return (await rankedState(sql(), nowMs)).launched;
}

// A build with no database (the static e2e server) has no ranked either: the
// nav and /play ask on every page, and should hear "not launched", not a 500.
export const hasDatabase = (): boolean => !!process.env.DATABASE_URL;
