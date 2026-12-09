// Replays and stats for ranked v2 matches: the same flow as the legacy
// ladder's (src/server/match-uploads.ts), against the ranked_ tables.
// Server only.

import { sql } from '../db';
import { deleteObject, objectSize, storageConfigured } from '../storage';
import type { StatsUpload } from '../../lib/match-stats';
import { PENDING_TAKEOVER_MIN, replayKeys, type ReplaySlotRequest } from '../../lib/match-replay';
import type { DoneResult, SlotResult } from '../match-uploads';

export interface RankedUploadTarget {
  phase: string;
  createdAt: Date;
  mapPath: string;
  players: { playerId: string; steamId: string }[];
}

export async function loadRankedUploadTarget(matchId: string): Promise<RankedUploadTarget | null> {
  const rows = await sql()<
    { phase: string; created_at: Date; map_path: string; player_id: string; steam_id: string }[]
  >`
    select m.phase, m.created_at, m.map_path, mp.player_id, p.steam_id
    from ranked_matches m
    join ranked_match_players mp on mp.match_id = m.id
    join players p on p.id = mp.player_id
    where m.id = ${matchId}`;
  if (rows.length === 0) return null;
  return {
    phase: rows[0].phase,
    createdAt: rows[0].created_at,
    mapPath: rows[0].map_path,
    players: rows.map((r) => ({ playerId: r.player_id, steamId: r.steam_id })),
  };
}

// A replay or stats exist once the game has been played.
export const UPLOADABLE_PHASES = ['playing', 'reporting', 'completed', 'disputed', 'voided'];

export async function saveRankedStats(matchId: string, uploaderId: string, s: StatsUpload): Promise<void> {
  await sql()`
    insert into ranked_match_stats (match_id, uploader_id, format, mod_version, build_id, tick_rate, end_tick, armies, timeline)
    values (${matchId}, ${uploaderId}, ${s.format}, ${s.modVersion}, ${s.buildId}, ${s.tickRate}, ${s.endTick},
            ${sql().json(s.armies as never)},
            case when exists (select 1 from ranked_match_stats where match_id = ${matchId} and uploader_id <> ${uploaderId})
                 then null else ${sql().json(s.timeline as never)}::jsonb end)
    on conflict (match_id, uploader_id) do update set
      format = excluded.format, mod_version = excluded.mod_version, build_id = excluded.build_id,
      tick_rate = excluded.tick_rate, end_tick = excluded.end_tick, armies = excluded.armies,
      timeline = coalesce(excluded.timeline, ranked_match_stats.timeline)`;
}

interface RankedReplayRow {
  match_id: string;
  uploader_id: string;
  object_key: string;
  sidecar_key: string | null;
  file_name: string;
  size_bytes: number;
  sidecar_bytes: number;
  status: 'pending' | 'ready' | 'expired';
  created_at: Date;
}

export async function loadRankedReplay(matchId: string): Promise<RankedReplayRow | null> {
  const [row] = await sql()<RankedReplayRow[]>`select * from ranked_replays where match_id = ${matchId}`;
  return row ?? null;
}

export async function reserveRankedReplay(
  matchId: string,
  matchCreatedAt: Date,
  uploaderId: string,
  r: ReplaySlotRequest,
): Promise<SlotResult> {
  const keys = replayKeys(matchId, matchCreatedAt);
  const sidecarKey = r.sidecarBytes > 0 ? keys.sidecar : null;
  const taken = await sql()`
    insert into ranked_replays (match_id, uploader_id, object_key, sidecar_key, file_name, size_bytes,
                                sidecar_bytes, sha256, game_version, build_id, map_path)
    values (${matchId}, ${uploaderId}, ${keys.object}, ${sidecarKey}, ${r.fileName}, ${r.sizeBytes},
            ${r.sidecarBytes}, ${r.sha256}, ${r.gameVersion}, ${r.buildId}, ${r.mapPath})
    on conflict (match_id) do update set
      uploader_id = excluded.uploader_id, object_key = excluded.object_key,
      sidecar_key = excluded.sidecar_key, file_name = excluded.file_name,
      size_bytes = excluded.size_bytes, sidecar_bytes = excluded.sidecar_bytes,
      sha256 = excluded.sha256, game_version = excluded.game_version,
      build_id = excluded.build_id, map_path = excluded.map_path,
      created_at = now(), ready_at = null
    where ranked_replays.status = 'pending'
      and (ranked_replays.uploader_id = excluded.uploader_id
           or ranked_replays.created_at < now() - interval '1 minute' * ${PENDING_TAKEOVER_MIN})
    returning match_id`;
  if (taken.length > 0) return { kind: 'reserved', objectKey: keys.object, sidecarKey };

  const existing = await loadRankedReplay(matchId);
  if (!existing || existing.status !== 'pending') return { kind: 'stored' };
  const waited = (Date.now() - existing.created_at.getTime()) / 1000;
  return { kind: 'busy', retryAfterS: Math.max(60, Math.ceil(PENDING_TAKEOVER_MIN * 60 - waited)) };
}

export async function completeRankedReplay(matchId: string, uploaderId: string): Promise<DoneResult> {
  const row = await loadRankedReplay(matchId);
  if (!row || row.uploader_id !== uploaderId) return { kind: 'none' };
  if (row.status === 'ready') return { kind: 'ok' };
  if (row.status !== 'pending') return { kind: 'none' };

  const size = await objectSize(row.object_key);
  if (size !== row.size_bytes) {
    await deleteObject(row.object_key).catch(() => {});
    if (row.sidecar_key) await deleteObject(row.sidecar_key).catch(() => {});
    await sql()`delete from ranked_replays where match_id = ${matchId} and status = 'pending'`;
    return {
      kind: 'mismatch',
      message: size === null ? 'Nothing was uploaded.' : `Stored ${size} bytes, expected ${row.size_bytes}.`,
    };
  }
  let sidecarKey = row.sidecar_key;
  if (sidecarKey && (await objectSize(sidecarKey)) !== row.sidecar_bytes) {
    await deleteObject(sidecarKey).catch(() => {});
    sidecarKey = null;
  }
  await sql()`
    update ranked_replays set status = 'ready', ready_at = now(), sidecar_key = ${sidecarKey}
    where match_id = ${matchId} and status = 'pending'`;
  return { kind: 'ok' };
}

// The same retention rule as the legacy ladder: kept until 30 days after a
// newer build shows up (never under 30 days), unknown builds 90 days.
// Hourly at most, from the slot request.
export async function pruneRankedReplays(): Promise<void> {
  if (!storageConfigured()) return;
  const claimed = await sql()`
    update site_jobs set last_run_at = now()
    where name = 'ranked_replay_prune' and last_run_at < now() - interval '1 hour'
    returning name`;
  if (claimed.length === 0) return;
  const due = await sql()<
    { match_id: string; object_key: string; sidecar_key: string | null; status: string }[]
  >`
    select r.match_id, r.object_key, r.sidecar_key, r.status from ranked_replays r
    where (r.status = 'pending' and r.created_at < now() - interval '1 day')
       or (r.status = 'ready' and (
             r.created_at < now() - interval '175 days'
          or (r.created_at < now() - interval '30 days' and (
                (r.build_id is null and r.created_at < now() - interval '90 days')
             or exists (select 1 from ranked_replays n
                        where n.build_id > r.build_id and n.created_at < now() - interval '30 days')))))
    order by r.created_at limit 25`;
  for (const r of due) {
    try {
      await deleteObject(r.object_key);
      if (r.sidecar_key) await deleteObject(r.sidecar_key);
    } catch (e) {
      console.warn(`[ranked replays] prune ${r.match_id}: ${(e as Error).message}`);
      continue;
    }
    if (r.status === 'pending') {
      await sql()`delete from ranked_replays where match_id = ${r.match_id} and status = 'pending'`;
    } else {
      await sql()`update ranked_replays set status = 'expired' where match_id = ${r.match_id}`;
    }
  }
}
