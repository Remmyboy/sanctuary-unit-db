// Ranked v2 matches: pairing the queue, the accept → lobby → join → start
// lifecycle, reports, and applying a result to ranks, MMR and the global
// rating. Server only. Everything that writes runs inside rankedTx (one
// advisory lock), and everything time-driven runs from `tick`, which every
// game poll calls — there is no cron.

import type { Tx } from '../db';
import { FACTIONS, type Faction } from '../../lib/mm';
import { recordDodge } from '../../lib/ranked/dodges';
import { rateGame } from '../../lib/ranked/glicko2';
import { applyLp, lpChange, rankFromMmr, titanDecay } from '../../lib/ranked/lp';
import { pairPlayers } from '../../lib/ranked/pairing';
import { settle, type EndReason, type MatchReport } from '../../lib/ranked/reports';
import type { RankedSettings } from '../../lib/ranked/settings';
import type { Season } from '../../lib/ranked/season';
import { rankLabel, rankSortKey, type Rank } from '../../lib/ranked/tiers';
import {
  FINAL_PHASES,
  PRE_PLAY_PHASES,
  type GameMatchView,
  type MatchPhase,
  type MatchResultView,
  type QueueFaction,
} from '../../lib/ranked/types';
import {
  ensureRankedPlayer,
  loadSettings,
  rankedState,
  rowRank,
  tryLockRanked,
  type RankedPlayerRow,
} from './core';
import { applyGlobal, expireGlobalGames } from './global';

// ---- rows -----------------------------------------------------------------------

export interface MatchRow {
  id: string;
  season_id: number;
  phase: MatchPhase;
  reason: string | null;
  map_name: string;
  map_path: string;
  host_player_id: string;
  build_id: string; // bigint
  deadline: Date | null;
  lobby_id: string | null;
  started_at: Date | null;
  confirm_at: Date | null;
  winner_id: string | null;
  duration_s: number | null;
  settled_by: string | null;
  created_at: Date;
  settled_at: Date | null;
}

export interface MatchPlayerRow {
  match_id: string;
  player_id: string;
  steam_id: string;
  name: string;
  slot: number;
  faction: Faction;
  queued_faction: QueueFaction;
  region: string | null;
  joined_at: Date;
  accepted_at: Date | null;
  joined_lobby_at: Date | null;
  started_at: Date | null;
  outcome: 'win' | 'loss' | null;
  rank_before: string | null;
  lp_before: number | null;
  rank_after: string | null;
  lp_after: number | null;
  lp_delta: number | null;
  promoted: boolean;
  demoted: boolean;
  placement_no: number | null;
  placed_at: string | null;
}

export interface LoadedMatch {
  match: MatchRow;
  players: MatchPlayerRow[];
}

export async function loadMatch(tx: Tx, matchId: string): Promise<LoadedMatch | null> {
  const [match] = await tx<MatchRow[]>`select * from ranked_matches where id = ${matchId}`;
  if (!match) return null;
  const players = await tx<MatchPlayerRow[]>`
    select mp.*, p.steam_id, coalesce(p.display_name, p.persona_name) as name
    from ranked_match_players mp join players p on p.id = mp.player_id
    where mp.match_id = ${matchId} order by mp.slot`;
  return { match, players };
}

// ---- the game's view ------------------------------------------------------------

function resultView(
  p: MatchPlayerRow,
  season: Pick<Season, 'placementGames'> | null,
): MatchResultView | null {
  if (!p.outcome) return null;
  const placing = p.placement_no !== null;
  return {
    won: p.outcome === 'win',
    lpDelta: placing ? null : p.lp_delta,
    before: p.rank_before && p.lp_before !== null ? { label: p.rank_before, lp: p.lp_before } : null,
    after: p.rank_after && p.lp_after !== null ? { label: p.rank_after, lp: p.lp_after } : null,
    promoted: p.promoted,
    demoted: p.demoted,
    placement: placing
      ? {
          played: p.placement_no!,
          of: season?.placementGames ?? p.placement_no!,
          ...(p.placed_at ? { placedAt: p.placed_at } : {}),
        }
      : null,
  };
}

export function gameMatchView(
  m: LoadedMatch,
  myPlayerId: string,
  season: Pick<Season, 'placementGames'> | null,
): GameMatchView {
  const me = m.players.find((p) => p.player_id === myPlayerId);
  const final = (FINAL_PHASES as readonly string[]).includes(m.match.phase) || m.match.phase === 'disputed';
  return {
    id: m.match.id,
    phase: m.match.phase,
    deadline:
      m.match.deadline && (PRE_PLAY_PHASES as readonly string[]).includes(m.match.phase)
        ? m.match.deadline.toISOString()
        : null,
    map: { name: m.match.map_name, path: m.match.map_path },
    lobbyId: m.match.lobby_id,
    you: {
      steamId: me?.steam_id ?? '',
      isHost: m.match.host_player_id === myPlayerId,
      accepted: !!me?.accepted_at,
    },
    players: m.players.map((p) => ({
      steamId: p.steam_id,
      name: p.name,
      faction: p.faction,
      slot: p.slot,
      accepted: !!p.accepted_at,
      isHost: p.player_id === m.match.host_player_id,
    })),
    reason: m.match.reason,
    result: final && me ? resultView(me, season) : null,
  };
}

// ---- helpers ---------------------------------------------------------------------

async function logEvent(
  tx: Tx,
  matchId: string,
  playerId: string | null,
  type: string,
  detail?: string | null,
) {
  await tx`
    insert into ranked_events (match_id, player_id, type, detail)
    values (${matchId}, ${playerId}, ${type}, ${detail ?? null})`;
}

async function dodge(tx: Tx, playerId: string, settings: RankedSettings, nowMs: number): Promise<void> {
  const [prev] = await tx<{ offenses: number; last_offense_at: Date | null; locked_until: Date | null }[]>`
    select offenses, last_offense_at, locked_until from ranked_dodges where player_id = ${playerId}`;
  const next = recordDodge(
    prev
      ? {
          offenses: prev.offenses,
          lastOffenseMs: prev.last_offense_at?.getTime() ?? null,
          lockedUntilMs: prev.locked_until?.getTime() ?? null,
        }
      : null,
    nowMs,
    settings,
  );
  await tx`
    insert into ranked_dodges (player_id, offenses, last_offense_at, locked_until)
    values (${playerId}, ${next.offenses}, ${new Date(next.lastOffenseMs!)},
            ${next.lockedUntilMs ? new Date(next.lockedUntilMs) : null})
    on conflict (player_id) do update set offenses = excluded.offenses,
      last_offense_at = excluded.last_offense_at, locked_until = excluded.locked_until`;
}

// Back into the queue with their original join time, so a dodged-on player
// loses no place. Skipped if the season has ended since.
async function requeue(tx: Tx, m: LoadedMatch, p: MatchPlayerRow, season: Season | null): Promise<void> {
  if (!season || season.id !== m.match.season_id) return;
  const [row] = await tx<{ mmr: number }[]>`
    select mmr from ranked_players where season_id = ${season.id} and player_id = ${p.player_id}`;
  if (!row) return;
  await tx`
    insert into ranked_queue (player_id, season_id, faction, build_id, region, mmr, joined_at, heartbeat_at)
    values (${p.player_id}, ${season.id}, ${p.queued_faction}, ${m.match.build_id}, ${p.region}, ${row.mmr},
            ${p.joined_at}, now())
    on conflict (player_id) do nothing`;
}

async function setPhase(
  tx: Tx,
  matchId: string,
  phase: MatchPhase,
  opts: { deadline?: Date | null; reason?: string | null } = {},
): Promise<void> {
  const settled = (FINAL_PHASES as readonly string[]).includes(phase);
  await tx`
    update ranked_matches set phase = ${phase},
      deadline = ${opts.deadline ?? null},
      reason = coalesce(${opts.reason ?? null}, reason),
      settled_at = case when ${settled} then now() else settled_at end
    where id = ${matchId}`;
}

// Ends a match before play. `dodgers` take a dodge; everyone else who was
// willing goes back into the queue when `requeueOthers` is set.
async function cancelMatch(
  tx: Tx,
  m: LoadedMatch,
  reason: string,
  dodgers: string[],
  requeueOthers: boolean,
  ctx: { settings: RankedSettings; season: Season | null; nowMs: number },
): Promise<void> {
  await setPhase(tx, m.match.id, 'cancelled', { reason });
  await logEvent(tx, m.match.id, null, 'cancelled', reason);
  for (const id of dodgers) await dodge(tx, id, ctx.settings, ctx.nowMs);
  if (requeueOthers) {
    for (const p of m.players) if (!dodgers.includes(p.player_id)) await requeue(tx, m, p, ctx.season);
  }
}

// ---- pairing -------------------------------------------------------------------------

const pick = <T>(xs: readonly T[]): T => xs[Math.floor(Math.random() * xs.length)];

async function pairQueue(tx: Tx, season: Season, settings: RankedSettings, nowMs: number): Promise<number> {
  const queue = await tx<
    {
      player_id: string;
      faction: QueueFaction;
      build_id: string;
      region: string | null;
      mmr: number;
      joined_at: Date;
    }[]
  >`select player_id, faction, build_id, region, mmr, joined_at from ranked_queue where season_id = ${season.id}`;
  if (queue.length < 2) return 0;
  const maps = await tx<{ name: string; path: string }[]>`
    select name, path from ranked_season_maps where season_id = ${season.id} and enabled`;
  if (maps.length === 0) {
    console.warn(`[ranked] ${season.name} has no enabled maps; nobody can be paired`);
    return 0;
  }

  const pairs = pairPlayers(
    queue.map((q) => ({
      playerId: q.player_id,
      mmr: q.mmr,
      buildId: Number(q.build_id),
      joinedMs: q.joined_at.getTime(),
    })),
    nowMs,
    settings,
  );
  const byId = new Map(queue.map((q) => [q.player_id, q]));
  for (const [a, b] of pairs) {
    const qa = byId.get(a)!;
    const qb = byId.get(b)!;
    const map = pick(maps);
    const host = Math.random() < 0.5 ? qa : qb;
    const slotA = Math.random() < 0.5 ? 1 : 2;
    const [m] = await tx<{ id: string }[]>`
      insert into ranked_matches (season_id, phase, map_name, map_path, host_player_id, build_id, deadline)
      values (${season.id}, 'accept', ${map.name}, ${map.path}, ${host.player_id}, ${qa.build_id},
              ${new Date(nowMs + settings.acceptS * 1000)})
      returning id`;
    for (const [q, slot] of [
      [qa, slotA],
      [qb, 3 - slotA],
    ] as const) {
      const faction: Faction = q.faction === 'Random' ? pick(FACTIONS) : q.faction;
      await tx`
        insert into ranked_match_players (match_id, player_id, slot, faction, queued_faction, region, joined_at)
        values (${m.id}, ${q.player_id}, ${slot}, ${faction}, ${q.faction}, ${q.region}, ${q.joined_at})`;
    }
    await tx`delete from ranked_queue where player_id in (${a}, ${b})`;
    await logEvent(tx, m.id, null, 'matched', `${Math.round(Math.abs(qa.mmr - qb.mmr))} MMR apart`);
  }
  return pairs.length;
}

// ---- the sweep -----------------------------------------------------------------------

const TIMEOUT_REASON: Partial<Record<MatchPhase, string>> = {
  lobby: 'lobby_timeout',
  joining: 'join_timeout',
  launching: 'start_timeout',
};

// Everything time-driven, then pairing. Skips (returns false) when another
// request holds the lock: it is doing the same work right now.
export async function tick(tx: Tx, nowMs = Date.now()): Promise<boolean> {
  if (!(await tryLockRanked(tx))) return false;
  const settings = await loadSettings(tx);
  const state = await rankedState(tx, nowMs);
  const season = state.active;
  const now = new Date(nowMs);
  const ctx = { settings, season, nowMs };

  // Queue: silent players and anyone left from a season that has ended.
  await tx`
    delete from ranked_queue
    where heartbeat_at < ${new Date(nowMs - settings.heartbeatS * 1000)}
       or season_id <> ${season?.id ?? -1}`;

  // Pre-play timeouts.
  const due = await tx<{ id: string }[]>`
    select id from ranked_matches
    where phase in ('accept', 'lobby', 'joining', 'launching') and deadline < ${now}`;
  for (const { id } of due) {
    const m = (await loadMatch(tx, id))!;
    if (m.match.phase === 'accept') {
      const missing = m.players.filter((p) => !p.accepted_at).map((p) => p.player_id);
      await cancelMatch(tx, m, 'accept_timeout', missing, true, ctx);
    } else {
      await cancelMatch(tx, m, TIMEOUT_REASON[m.match.phase] ?? 'timeout', [], false, ctx);
    }
  }

  // A lone claimed win whose confirm window has run out.
  const confirmed = await tx<{ id: string }[]>`
    select id from ranked_matches where phase = 'reporting' and confirm_at < ${now}`;
  for (const { id } of confirmed) await settleMatch(tx, id, settings, 'confirm', nowMs, true);

  // Started and never reported.
  await tx`
    update ranked_matches set phase = 'voided', reason = 'abandoned', settled_at = now()
    where phase in ('playing', 'reporting')
      and started_at < ${new Date(nowMs - settings.abandonH * 3_600_000)}`;

  // Hourly: Titan decay and expiring unrated global games.
  const [claimed] = await tx`
    update site_jobs set last_run_at = now()
    where name = 'ranked_hourly' and last_run_at < now() - interval '1 hour' returning name`;
  if (claimed) {
    if (season) await decayTitans(tx, season, settings, nowMs);
    await expireGlobalGames(tx);
  }

  if (season) await pairQueue(tx, season, settings, nowMs);
  return true;
}

async function decayTitans(tx: Tx, season: Season, settings: RankedSettings, nowMs: number): Promise<void> {
  const rows = await tx<RankedPlayerRow[]>`
    select * from ranked_players where season_id = ${season.id} and tier = 'titan' and last_played_at is not null`;
  for (const r of rows) {
    const rank = rowRank(r);
    if (!rank) continue;
    const d = titanDecay(
      rank,
      r.last_played_at!.getTime(),
      r.decay_applied_at?.getTime() ?? null,
      nowMs,
      season.decayDays,
      settings.decayLpPerDay,
    );
    if (!d) continue;
    await tx`
      update ranked_players set lp = ${d.lp}, decay_applied_at = ${new Date(d.appliedThroughMs)}
      where season_id = ${season.id} and player_id = ${r.player_id}`;
  }
}

// ---- results -------------------------------------------------------------------------

async function loadReports(tx: Tx, matchId: string): Promise<MatchReport[]> {
  const rows = await tx<
    {
      player_id: string;
      winner_id: string | null;
      duration_s: number;
      end_reason: EndReason;
      checksum: string | null;
    }[]
  >`select player_id, winner_id, duration_s, end_reason, checksum from ranked_reports where match_id = ${matchId}`;
  return rows.map((r) => ({
    playerId: r.player_id,
    winnerId: r.winner_id,
    durationS: r.duration_s,
    endReason: r.end_reason,
    checksum: r.checksum,
  }));
}

// Settles a match from its reports. `windowClosed` turns a lone claimed win
// into a result (the confirm window has run out).
export async function settleMatch(
  tx: Tx,
  matchId: string,
  settings: RankedSettings,
  by: 'reports' | 'confirm',
  nowMs: number,
  windowClosed = false,
): Promise<void> {
  const m = await loadMatch(tx, matchId);
  if (!m || !['launching', 'playing', 'reporting'].includes(m.match.phase)) return;
  const reports = await loadReports(tx, matchId);
  const verdict = settle(reports, settings.voidUnderS);
  const duration = reports.length ? Math.max(...reports.map((r) => r.durationS)) : null;
  await tx`update ranked_matches set duration_s = ${duration} where id = ${matchId}`;

  switch (verdict.kind) {
    case 'wait':
      return;
    case 'void':
      await setPhase(tx, matchId, 'voided', { reason: verdict.reason });
      await tx`update ranked_matches set settled_by = ${by} where id = ${matchId}`;
      return;
    case 'dispute':
      await tx`update ranked_matches set phase = 'disputed', deadline = null where id = ${matchId}`;
      return;
    case 'confirm':
      if (!windowClosed) {
        await tx`
          update ranked_matches set phase = 'reporting',
            confirm_at = coalesce(confirm_at, ${new Date(nowMs + settings.confirmMin * 60_000)})
          where id = ${matchId}`;
        return;
      }
      await applyResult(tx, m, verdict.winnerId, by, settings, nowMs);
      return;
    case 'complete':
      await applyResult(tx, m, verdict.winnerId, by, settings, nowMs);
  }
}

// The heart of it: MMR, LP/placements and the global rating for both
// players, recorded on the match so the result screen and history can show it.
export async function applyResult(
  tx: Tx,
  m: LoadedMatch,
  winnerId: string,
  by: 'reports' | 'confirm' | 'admin',
  settings: RankedSettings,
  nowMs: number,
): Promise<void> {
  const [seasonRow] = (await rankedState(tx, nowMs)).seasons.filter((s) => s.id === m.match.season_id);
  const season = seasonRow!;
  const rows = new Map<string, RankedPlayerRow>();
  for (const p of m.players)
    rows.set(p.player_id, await ensureRankedPlayer(tx, season, p.player_id, settings));

  const [a, b] = m.players;
  const ga = rows.get(a.player_id)!;
  const gb = rows.get(b.player_id)!;
  const glicko = (r: RankedPlayerRow) => ({ rating: r.mmr, rd: r.rd, vol: r.vol });
  const next = new Map([
    [a.player_id, rateGame(glicko(ga), glicko(gb), a.player_id === winnerId ? 1 : 0)],
    [b.player_id, rateGame(glicko(gb), glicko(ga), b.player_id === winnerId ? 1 : 0)],
  ]);

  for (const p of m.players) {
    const r = rows.get(p.player_id)!;
    const won = p.player_id === winnerId;
    const g = next.get(p.player_id)!;
    const before = rowRank(r);
    let after: Rank | null = before;
    let delta: number | null = null;
    let promoted = false;
    let demoted = false;
    let protectedGames = r.protected_games;
    let placementNo: number | null = null;
    let placedAt: string | null = null;
    let placementsPlayed = r.placements_played;

    if (!before) {
      placementsPlayed += 1;
      placementNo = placementsPlayed;
      if (placementsPlayed >= season.placementGames) {
        after = rankFromMmr(g.rating, settings, season.placementCapStep);
        placedAt = rankLabel(after);
        protectedGames = 0;
      }
    } else {
      delta = lpChange(won, r.mmr, before, settings);
      const out = applyLp(before, delta, r.protected_games, settings);
      after = out.rank;
      promoted = out.promoted;
      demoted = out.demoted;
      protectedGames = out.protectedGames;
    }

    const peak = rowRank({ tier: r.peak_tier, division: r.peak_division, lp: r.peak_lp });
    const newPeak = after && (!peak || rankSortKey(after) > rankSortKey(peak)) ? after : peak;

    await tx`
      update ranked_players set
        mmr = ${g.rating}, rd = ${g.rd}, vol = ${g.vol},
        tier = ${after?.tier ?? null}, division = ${after?.division ?? null}, lp = ${after?.lp ?? null},
        placements_played = ${placementsPlayed}, protected_games = ${protectedGames},
        wins = wins + ${won ? 1 : 0}, losses = losses + ${won ? 0 : 1},
        peak_tier = ${newPeak?.tier ?? null}, peak_division = ${newPeak?.division ?? null}, peak_lp = ${newPeak?.lp ?? null},
        last_played_at = ${new Date(nowMs)}, decay_applied_at = null
      where season_id = ${season.id} and player_id = ${p.player_id}`;
    await tx`
      update ranked_match_players set
        outcome = ${won ? 'win' : 'loss'}, mmr_before = ${r.mmr}, mmr_after = ${g.rating},
        rank_before = ${before ? rankLabel(before) : null}, lp_before = ${before?.lp ?? null},
        rank_after = ${after ? rankLabel(after) : null}, lp_after = ${after?.lp ?? null},
        lp_delta = ${delta}, promoted = ${promoted}, demoted = ${demoted},
        placement_no = ${placementNo}, placed_at = ${placedAt}
      where match_id = ${m.match.id} and player_id = ${p.player_id}`;
  }

  await applyGlobal(tx, [
    { playerIds: [winnerId], place: 1 },
    { playerIds: m.players.filter((p) => p.player_id !== winnerId).map((p) => p.player_id), place: 2 },
  ]);
  await tx`
    update ranked_matches set phase = 'completed', winner_id = ${winnerId}, settled_by = ${by},
      settled_at = now(), deadline = null, confirm_at = null
    where id = ${m.match.id}`;
  await logEvent(tx, m.match.id, null, 'completed', by);
}

// ---- the game's actions ------------------------------------------------------------------

export type ActionError =
  | { error: 'not_found' }
  | { error: 'forbidden'; message: string }
  | { error: 'wrong_phase'; message: string };

const wrongPhase = (m: LoadedMatch, want: string): ActionError => ({
  error: 'wrong_phase',
  message: `The match is in ${m.match.phase}, not ${want}.`,
});

interface ActionCtx {
  settings: RankedSettings;
  season: Season | null;
  nowMs: number;
}

export async function actionContext(tx: Tx, nowMs = Date.now()): Promise<ActionCtx> {
  // Bring timeouts up to date first, so an action never lands on a match
  // that has in fact already timed out.
  await tick(tx, nowMs);
  return { settings: await loadSettings(tx), season: (await rankedState(tx, nowMs)).active, nowMs };
}

export async function accept(
  tx: Tx,
  matchId: string,
  playerId: string,
  yes: boolean,
): Promise<ActionError | null> {
  const ctx = await actionContext(tx);
  const m = await loadMatch(tx, matchId);
  const me = m?.players.find((p) => p.player_id === playerId);
  if (!m || !me) return { error: 'not_found' };
  if (m.match.phase !== 'accept') return wrongPhase(m, 'accept');
  await logEvent(tx, matchId, playerId, yes ? 'accepted' : 'declined');
  if (!yes) {
    await cancelMatch(tx, m, 'declined', [playerId], true, ctx);
    return null;
  }
  await tx`
    update ranked_match_players set accepted_at = coalesce(accepted_at, now())
    where match_id = ${matchId} and player_id = ${playerId}`;
  const waiting = m.players.filter((p) => p.player_id !== playerId && !p.accepted_at);
  if (waiting.length === 0) {
    await setPhase(tx, matchId, 'lobby', { deadline: new Date(ctx.nowMs + ctx.settings.lobbyS * 1000) });
  }
  return null;
}

export async function postLobby(
  tx: Tx,
  matchId: string,
  playerId: string,
  lobbyId: string,
): Promise<ActionError | null> {
  const ctx = await actionContext(tx);
  const m = await loadMatch(tx, matchId);
  if (!m || !m.players.some((p) => p.player_id === playerId)) return { error: 'not_found' };
  if (m.match.host_player_id !== playerId)
    return { error: 'forbidden', message: 'Only the host posts the lobby.' };
  if (m.match.phase !== 'lobby') return wrongPhase(m, 'lobby');
  await tx`update ranked_matches set lobby_id = ${lobbyId} where id = ${matchId}`;
  await setPhase(tx, matchId, 'joining', { deadline: new Date(ctx.nowMs + ctx.settings.joinS * 1000) });
  await logEvent(tx, matchId, playerId, 'lobby_created', lobbyId);
  return null;
}

export const GAME_EVENTS = ['joined', 'started', 'failed', 'left'] as const;
export type GameEvent = (typeof GAME_EVENTS)[number];

export async function postEvent(
  tx: Tx,
  matchId: string,
  playerId: string,
  type: GameEvent,
  detail: string | null,
): Promise<ActionError | null> {
  const ctx = await actionContext(tx);
  const m = await loadMatch(tx, matchId);
  if (!m || !m.players.some((p) => p.player_id === playerId)) return { error: 'not_found' };
  await logEvent(tx, matchId, playerId, type, detail);
  const phase = m.match.phase;
  const prePlay = (PRE_PLAY_PHASES as readonly string[]).includes(phase);

  if (type === 'failed') {
    if (!prePlay) return wrongPhase(m, 'a launch phase');
    await cancelMatch(tx, m, 'failed', [], false, ctx);
    return null;
  }
  if (type === 'left') {
    // After the start, leaving is a loss and arrives as a report instead.
    if (!prePlay) return null;
    await cancelMatch(tx, m, 'left', [playerId], true, ctx);
    return null;
  }
  if (type === 'joined') {
    if (phase !== 'joining') return wrongPhase(m, 'joining');
    if (playerId === m.match.host_player_id)
      return { error: 'forbidden', message: 'The host does not join.' };
    await tx`update ranked_match_players set joined_lobby_at = now() where match_id = ${matchId} and player_id = ${playerId}`;
    await setPhase(tx, matchId, 'launching', { deadline: new Date(ctx.nowMs + ctx.settings.startS * 1000) });
    return null;
  }
  // started: tolerated from `joining` too, in case `joined` was lost.
  if (phase !== 'launching' && phase !== 'joining') {
    return phase === 'playing' ? null : wrongPhase(m, 'launching');
  }
  await tx`update ranked_match_players set started_at = coalesce(started_at, now()) where match_id = ${matchId} and player_id = ${playerId}`;
  const others = m.players.filter((p) => p.player_id !== playerId && !p.started_at);
  if (others.length === 0) {
    await tx`
      update ranked_matches set phase = 'playing', deadline = null, started_at = now() where id = ${matchId}`;
  }
  return null;
}

export interface ReportInput {
  winnerSteamId: string | null;
  durationS: number;
  endReason: EndReason;
  checksum: string | null;
  buildId: number | null;
}

export async function postReport(
  tx: Tx,
  matchId: string,
  playerId: string,
  r: ReportInput,
): Promise<ActionError | null> {
  const ctx = await actionContext(tx);
  const m = await loadMatch(tx, matchId);
  if (!m || !m.players.some((p) => p.player_id === playerId)) return { error: 'not_found' };
  const winner = r.winnerSteamId === null ? null : m.players.find((p) => p.steam_id === r.winnerSteamId);
  if (r.winnerSteamId !== null && !winner) {
    return { error: 'forbidden', message: 'winnerSteamId is not a player in this match.' };
  }
  const phase = m.match.phase;
  if (!['launching', 'playing', 'reporting', 'completed', 'disputed', 'voided'].includes(phase)) {
    return wrongPhase(m, 'playing');
  }
  await tx`
    insert into ranked_reports (match_id, player_id, winner_id, duration_s, end_reason, checksum, build_id)
    values (${matchId}, ${playerId}, ${winner?.player_id ?? null}, ${Math.round(r.durationS)}, ${r.endReason},
            ${r.checksum}, ${r.buildId})
    on conflict (match_id, player_id) do nothing`;
  // A report while still "launching" means the start event was lost: the game ran.
  if (phase === 'launching') {
    await tx`update ranked_matches set phase = 'playing', deadline = null, started_at = coalesce(started_at, now()) where id = ${matchId}`;
  }
  await settleMatch(tx, matchId, ctx.settings, 'reports', ctx.nowMs);
  return null;
}
