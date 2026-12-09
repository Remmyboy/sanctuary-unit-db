// The ranked queue as the game drives it: join, leave, and the 2-second
// poll that is both the heartbeat and the moment the sweep and the pairing
// run. Server only.

import { sql, type Tx } from '../db';
import { lockedUntil } from '../../lib/ranked/dodges';
import type { Season } from '../../lib/ranked/season';
import { API_VERSION, FINAL_PHASES, type QueueFaction, type QueueStateView } from '../../lib/ranked/types';
import {
  ensureRankedPlayer,
  loadSettings,
  lockoutView,
  rankedBan,
  rankedState,
  rankedTx,
  seasonView,
  type RankedState,
} from './core';
import { gameMatchView, loadMatch, tick } from './match';

// How long a just-finished pre-play match stays in the poll answer, so the
// game sees why it ended before the state moves on.
const RECENT_S = 30;

export type QueueError =
  | { error: 'ranked_not_open'; opensAt: string | null }
  | { error: 'forbidden'; message: string }
  | { error: 'locked_out'; lockout: { until: string; offenses: number } }
  | { error: 'build_too_old'; minBuild: number }
  | { error: 'in_match'; matchId: string };

async function openMatchId(db: Tx | ReturnType<typeof sql>, playerId: string): Promise<string | null> {
  const [row] = await db<{ id: string }[]>`
    select m.id from ranked_matches m join ranked_match_players mp on mp.match_id = m.id
    where mp.player_id = ${playerId} and m.phase not in ('completed', 'voided', 'cancelled', 'disputed')
    order by m.created_at desc limit 1`;
  return row?.id ?? null;
}

// The player's most relevant match: an open one, else one that just ended.
async function currentMatchId(db: Tx, playerId: string): Promise<string | null> {
  const open = await openMatchId(db, playerId);
  if (open) return open;
  const [recent] = await db<{ id: string }[]>`
    select m.id from ranked_matches m join ranked_match_players mp on mp.match_id = m.id
    where mp.player_id = ${playerId} and m.settled_at > now() - interval '1 second' * ${RECENT_S}
      and m.phase in ('cancelled', 'voided')
    order by m.settled_at desc limit 1`;
  return recent?.id ?? null;
}

export async function queueState(tx: Tx, playerId: string, state: RankedState): Promise<QueueStateView> {
  const [q] = await tx<{ joined_at: Date; faction: QueueFaction }[]>`
    select joined_at, faction from ranked_queue where player_id = ${playerId}`;
  const matchId = await currentMatchId(tx, playerId);
  const m = matchId ? await loadMatch(tx, matchId) : null;
  const season = m ? (state.seasons.find((s) => s.id === m.match.season_id) ?? null) : null;
  const matchView = m ? gameMatchView(m, playerId, season) : null;
  const live = m && !(FINAL_PHASES as readonly string[]).includes(m.match.phase);
  const [{ n }] = await tx<{ n: number }[]>`select count(*)::int as n from ranked_queue`;
  return {
    apiVersion: API_VERSION,
    state: live ? 'match' : q ? 'queued' : 'idle',
    queue: q ? { joinedAt: q.joined_at.toISOString(), faction: q.faction, inQueue: n } : null,
    match: matchView,
    lockout: await lockoutView(tx, playerId),
  };
}

export interface JoinInput {
  faction: QueueFaction;
  buildId: number;
  region: string | null;
}

export async function queueAction(
  playerId: string,
  action: 'join' | 'leave' | 'poll',
  join: JoinInput | null,
): Promise<QueueStateView | QueueError> {
  return rankedTx(async (tx) => {
    const nowMs = Date.now();
    const state = await rankedState(tx, nowMs);
    const season = state.active;

    if (action === 'join') {
      const refused = await canJoin(tx, playerId, season, state, join!, nowMs);
      if (refused) return refused;
      const settings = await loadSettings(tx);
      const row = await ensureRankedPlayer(tx, season!, playerId, settings);
      await tx`
        insert into ranked_queue (player_id, season_id, faction, build_id, region, mmr)
        values (${playerId}, ${season!.id}, ${join!.faction}, ${join!.buildId}, ${join!.region}, ${row.mmr})
        on conflict (player_id) do update set
          faction = excluded.faction, build_id = excluded.build_id, region = excluded.region,
          mmr = excluded.mmr, heartbeat_at = now()`;
    } else if (action === 'leave') {
      await tx`delete from ranked_queue where player_id = ${playerId}`;
    } else {
      await tx`update ranked_queue set heartbeat_at = now() where player_id = ${playerId}`;
    }

    await tick(tx, nowMs);
    return queueState(tx, playerId, await rankedState(tx, nowMs));
  }, `ranked queue ${action}`);
}

async function canJoin(
  tx: Tx,
  playerId: string,
  season: Season | null,
  state: RankedState,
  join: JoinInput,
  nowMs: number,
): Promise<QueueError | null> {
  if (!season) return { error: 'ranked_not_open', opensAt: state.next?.startsAt ?? null };
  const ban = await rankedBan(tx, playerId);
  if (ban) {
    return {
      error: 'forbidden',
      message: `Banned from ranked${ban.until ? ` until ${ban.until.toISOString()}` : ''}${ban.reason ? `: ${ban.reason}` : ''}.`,
    };
  }
  const [d] = await tx<{ offenses: number; locked_until: Date | null }[]>`
    select offenses, locked_until from ranked_dodges where player_id = ${playerId}`;
  const until = lockedUntil(
    d
      ? { offenses: d.offenses, lastOffenseMs: null, lockedUntilMs: d.locked_until?.getTime() ?? null }
      : null,
    nowMs,
  );
  if (until)
    return { error: 'locked_out', lockout: { until: new Date(until).toISOString(), offenses: d!.offenses } };
  if (season.minBuild !== null && join.buildId < season.minBuild) {
    return { error: 'build_too_old', minBuild: season.minBuild };
  }
  const open = await openMatchId(tx, playerId);
  if (open) return { error: 'in_match', matchId: open };
  return null;
}

// GET /api/v2/ranked/status: public, cheap.
export async function statusView(): Promise<{
  open: boolean;
  launched: boolean;
  season: ReturnType<typeof seasonView> | null;
  nextSeason: ReturnType<typeof seasonView> | null;
  inQueue: number;
}> {
  const state = await rankedState(sql());
  const [{ n }] = await sql()<{ n: number }[]>`select count(*)::int as n from ranked_queue`;
  return {
    open: state.active !== null,
    launched: state.launched,
    season: state.current ? seasonView(state.current) : null,
    nextSeason: state.next ? seasonView(state.next) : null,
    inQueue: n,
  };
}
