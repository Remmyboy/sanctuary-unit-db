// Read-only ranked v2 views: a player's rank card (for the game and the
// site), the season leaderboard, a player's profile and a match page.
// Server only.

import { sql } from '../db';
import { isTierId, rankPosition, rankSortKey, type TierId } from '../../lib/ranked/tiers';
import type {
  GlobalView,
  LeaderboardEntry,
  PlayerMatchEntry,
  RankView,
  RankedProfileView,
  SeasonHistoryEntry,
  SiteMatchView,
} from '../../lib/ranked/types';
import type { Faction } from '../../lib/mm';
import { parseRankLabel, rankLabel } from '../../lib/ranked/tiers';
import {
  globalView,
  leaderboardPosition,
  rankView,
  rankedState,
  rowRank,
  seasonView,
  type RankedPlayerRow,
} from './core';

export async function rankCard(
  playerId: string,
): Promise<{ season: ReturnType<typeof seasonView> | null; rank: RankView | null; global: GlobalView }> {
  const db = sql();
  const state = await rankedState(db);
  const season = state.current;
  let rank: RankView | null = null;
  if (season) {
    const [row] = await db<RankedPlayerRow[]>`
      select * from ranked_players where season_id = ${season.id} and player_id = ${playerId}`;
    if (row) rank = rankView(row, season, await leaderboardPosition(db, season.id, row));
  }
  return { season: season ? seasonView(season) : null, rank, global: await globalView(db, playerId) };
}

export async function playerBySteamId(
  steamId: string,
): Promise<{ id: string; name: string; avatarUrl: string | null } | null> {
  const [p] = await sql()<{ id: string; name: string; avatar_url: string | null }[]>`
    select id, coalesce(display_name, persona_name) as name, avatar_url from players where steam_id = ${steamId}`;
  return p ? { id: p.id, name: p.name, avatarUrl: p.avatar_url } : null;
}

export async function leaderboard(seasonId: number, tier: TierId | null): Promise<LeaderboardEntry[]> {
  const rows = await sql()<
    (Pick<RankedPlayerRow, 'tier' | 'division' | 'lp' | 'wins' | 'losses'> & {
      steam_id: string;
      name: string;
      avatar_url: string | null;
    })[]
  >`
    select rp.tier, rp.division, rp.lp, rp.wins, rp.losses, p.steam_id,
           coalesce(p.display_name, p.persona_name) as name, p.avatar_url
    from ranked_players rp join players p on p.id = rp.player_id
    where rp.season_id = ${seasonId} and rp.tier is not null`;
  const ranked = rows
    .map((r) => ({ r, rank: rowRank(r)! }))
    .filter((x) => x.rank)
    .sort((a, b) => rankSortKey(b.rank) - rankSortKey(a.rank) || b.r.wins - a.r.wins);
  return ranked
    .map(({ r, rank }, i) => ({
      position: i + 1,
      steamId: r.steam_id,
      name: r.name,
      avatarUrl: r.avatar_url,
      tier: rank.tier,
      division: rank.division,
      label: rankLabel(rank),
      lp: rank.lp,
      wins: r.wins,
      losses: r.losses,
    }))
    .filter((e) => !tier || e.tier === tier)
    .slice(0, 500);
}

export async function profile(steamId: string): Promise<RankedProfileView | null> {
  const player = await playerBySteamId(steamId);
  if (!player) return null;
  const db = sql();
  const card = await rankCard(player.id);
  const state = await rankedState(db);

  const seasons = await db<(RankedPlayerRow & { season_name: string })[]>`
    select rp.*, s.name as season_name from ranked_players rp join ranked_seasons s on s.id = rp.season_id
    where rp.player_id = ${player.id} order by s.starts_at desc`;
  const labelled = (tier: string | null, division: number | null, lp: number | null) =>
    tier && isTierId(tier) && lp !== null ? { label: rankLabel({ tier, division }), lp, tier } : null;
  const history: SeasonHistoryEntry[] = seasons.map((s) => ({
    seasonId: s.season_id,
    seasonName: s.season_name,
    final: labelled(s.tier, s.division, s.lp),
    peak: labelled(s.peak_tier, s.peak_division, s.peak_lp),
    wins: s.wins,
    losses: s.losses,
  }));

  const matches = await db<
    {
      match_id: string;
      created_at: Date;
      season_id: number;
      phase: PlayerMatchEntry['phase'];
      outcome: 'win' | 'loss' | null;
      faction: Faction;
      opp_steam: string;
      opp_name: string;
      opp_faction: Faction;
      map_name: string;
      lp_delta: number | null;
      rank_after: string | null;
      lp_after: number | null;
      duration_s: number | null;
      has_replay: boolean;
      settled_at: Date | null;
    }[]
  >`
    select m.id as match_id, m.created_at, m.season_id, m.phase, mp.outcome, mp.faction,
           op.steam_id as opp_steam, coalesce(op.display_name, op.persona_name) as opp_name, omp.faction as opp_faction,
           m.map_name, mp.lp_delta, mp.rank_after, mp.lp_after, m.duration_s, m.settled_at,
           exists (select 1 from ranked_replays r where r.match_id = m.id and r.status = 'ready') as has_replay
    from ranked_match_players mp
    join ranked_matches m on m.id = mp.match_id
    join ranked_match_players omp on omp.match_id = m.id and omp.player_id <> mp.player_id
    join players op on op.id = omp.player_id
    where mp.player_id = ${player.id} and m.phase in ('completed', 'disputed', 'voided', 'playing', 'reporting')
    order by m.created_at desc limit 50`;

  const season = state.current;
  const lpHistory = matches
    .filter(
      (m) =>
        season && m.season_id === season.id && m.phase === 'completed' && m.rank_after && m.lp_after !== null,
    )
    .map((m) => {
      const r = parseRankLabel(m.rank_after!)!;
      return {
        at: (m.settled_at ?? m.created_at).toISOString(),
        position: rankPosition({ ...r, lp: m.lp_after! }),
        label: m.rank_after!,
        lp: m.lp_after!,
      };
    })
    .reverse();

  return {
    steamId,
    name: player.name,
    avatarUrl: player.avatarUrl,
    season: card.season,
    rank: card.rank,
    global: card.global,
    history,
    lpHistory,
    matches: matches.map((m) => ({
      matchId: m.match_id,
      at: m.created_at.toISOString(),
      seasonId: m.season_id,
      phase: m.phase,
      won: m.outcome === null ? null : m.outcome === 'win',
      faction: m.faction,
      opponent: { steamId: m.opp_steam, name: m.opp_name, faction: m.opp_faction },
      mapName: m.map_name,
      lpDelta: m.lp_delta,
      rankAfter: m.rank_after,
      durationS: m.duration_s,
      hasReplay: m.has_replay,
    })),
  };
}

export async function siteMatch(matchId: string): Promise<SiteMatchView | null> {
  const db = sql();
  const [m] = await db<
    {
      id: string;
      season_id: number;
      season_name: string;
      phase: SiteMatchView['phase'];
      reason: string | null;
      map_name: string;
      created_at: Date;
      started_at: Date | null;
      settled_at: Date | null;
      duration_s: number | null;
      settled_by: string | null;
      host_player_id: string;
    }[]
  >`
    select m.*, s.name as season_name from ranked_matches m join ranked_seasons s on s.id = m.season_id
    where m.id = ${matchId}`;
  if (!m) return null;
  const players = await db<
    {
      player_id: string;
      steam_id: string;
      name: string;
      avatar_url: string | null;
      faction: Faction;
      slot: number;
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
    }[]
  >`
    select mp.*, p.steam_id, coalesce(p.display_name, p.persona_name) as name, p.avatar_url
    from ranked_match_players mp join players p on p.id = mp.player_id
    where mp.match_id = ${matchId} order by mp.slot`;
  const [replay] = await db<
    { status: 'pending' | 'ready' | 'expired'; size_bytes: number; file_name: string }[]
  >`
    select status, size_bytes, file_name from ranked_replays where match_id = ${matchId}`;
  const reports = await db<
    {
      steam_id: string;
      winner_steam: string | null;
      duration_s: number;
      end_reason: string;
      checksum: string | null;
    }[]
  >`
    select p.steam_id, w.steam_id as winner_steam, r.duration_s, r.end_reason, r.checksum
    from ranked_reports r join players p on p.id = r.player_id left join players w on w.id = r.winner_id
    where r.match_id = ${matchId} order by r.created_at`;
  return {
    id: m.id,
    seasonId: m.season_id,
    seasonName: m.season_name,
    phase: m.phase,
    reason: m.reason,
    mapName: m.map_name,
    createdAt: m.created_at.toISOString(),
    startedAt: m.started_at?.toISOString() ?? null,
    settledAt: m.settled_at?.toISOString() ?? null,
    durationS: m.duration_s,
    settledBy: m.settled_by,
    players: players.map((p) => ({
      steamId: p.steam_id,
      name: p.name,
      avatarUrl: p.avatar_url,
      faction: p.faction,
      slot: p.slot,
      isHost: p.player_id === m.host_player_id,
      outcome: p.outcome,
      rankBefore: p.rank_before,
      lpBefore: p.lp_before,
      rankAfter: p.rank_after,
      lpAfter: p.lp_after,
      lpDelta: p.lp_delta,
      promoted: p.promoted,
      demoted: p.demoted,
      placementNo: p.placement_no,
      placedAt: p.placed_at,
    })),
    replay: replay
      ? { status: replay.status, sizeBytes: replay.size_bytes, fileName: replay.file_name }
      : null,
    reports: reports.map((r) => ({
      steamId: r.steam_id,
      winnerSteamId: r.winner_steam,
      durationS: r.duration_s,
      endReason: r.end_reason,
      checksum: r.checksum,
    })),
  };
}
