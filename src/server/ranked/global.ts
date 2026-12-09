// The global rating, server side: applying a rated game (ranked matches
// call applyGlobal directly; everything else arrives as client reports via
// POST /api/v2/ratings/game) and the lookup the game balances lobbies with.

import type { Tx } from '../db';
import { sql } from '../db';
import {
  PROVISIONAL_GAMES,
  SKILL_DEFAULT,
  displayRating,
  rateTeams,
  type Skill,
} from '../../lib/ranked/openskill';
import {
  GLOBAL_PENDING_H,
  ineligibleReason,
  readyToRate,
  resultKey,
  type GameReport,
} from '../../lib/ranked/global-game';
import { rankedTx } from './core';

async function skills(tx: Tx, playerIds: string[]): Promise<Map<string, Skill & { games: number }>> {
  const rows = await tx<{ player_id: string; mu: number; sigma: number; games: number }[]>`
    select player_id, mu, sigma, games from global_ratings where player_id in ${tx(playerIds)}`;
  const out = new Map(rows.map((r) => [r.player_id, { mu: r.mu, sigma: r.sigma, games: r.games }]));
  for (const id of playerIds) if (!out.has(id)) out.set(id, { ...SKILL_DEFAULT, games: 0 });
  return out;
}

export interface GlobalTeam {
  playerIds: string[];
  place: number;
}

// Rates one game and stores the new skills. Returns each player's display
// rating before and after, for the game's own record.
export async function applyGlobal(
  tx: Tx,
  teams: GlobalTeam[],
): Promise<Map<string, { before: number; after: number }>> {
  const ids = teams.flatMap((t) => t.playerIds);
  const now = await skills(tx, ids);
  const rated = rateTeams(
    teams.map((t) => ({ players: t.playerIds.map((id) => now.get(id)!), place: t.place })),
  );
  const out = new Map<string, { before: number; after: number }>();
  for (const [i, team] of teams.entries()) {
    const best = Math.min(...teams.map((t) => t.place));
    for (const [j, id] of team.playerIds.entries()) {
      const before = now.get(id)!;
      const after = rated[i][j];
      out.set(id, { before: displayRating(before), after: displayRating(after) });
      await tx`
        insert into global_ratings (player_id, mu, sigma, games, wins, updated_at)
        values (${id}, ${after.mu}, ${after.sigma}, 1, ${team.place === best ? 1 : 0}, now())
        on conflict (player_id) do update set
          mu = excluded.mu, sigma = excluded.sigma, games = global_ratings.games + 1,
          wins = global_ratings.wins + excluded.wins, updated_at = now()`;
    }
  }
  return out;
}

// Steam ids → player ids, creating a bare player row for anyone who has
// never been seen (a report can name players who never signed in).
async function playerIds(tx: Tx, steamIds: string[]): Promise<Map<string, string>> {
  for (const s of steamIds) {
    await tx`
      insert into players (steam_id, persona_name) values (${s}, ${`Player ${s.slice(-4)}`})
      on conflict (steam_id) do nothing`;
  }
  const rows = await tx<{ id: string; steam_id: string }[]>`
    select id, steam_id from players where steam_id in ${tx(steamIds)}`;
  return new Map(rows.map((r) => [r.steam_id, r.id]));
}

export type GameReportStatus =
  { status: 'ineligible'; reason: string } | { status: 'pending' | 'rated' | 'disputed'; reason: null };

export async function reportGlobalGame(
  reporter: { playerId: string; steamId: string },
  g: GameReport,
): Promise<GameReportStatus | 'not_a_player'> {
  if (!g.teams.some((t) => t.players.includes(reporter.steamId))) return 'not_a_player';
  const why = ineligibleReason(g);
  if (why) return { status: 'ineligible', reason: why };
  const key = resultKey(g);

  return rankedTx(async (tx) => {
    await tx`
      insert into global_games (id, result_key, report, duration_s, build_id)
      values (${g.gameId}, ${key}, ${tx.json(g as never)}, ${g.durationS}, ${g.buildId})
      on conflict (id) do nothing`;
    const [game] = await tx<{ status: string; result_key: string; report: GameReport }[]>`
      select status, result_key, report from global_games where id = ${g.gameId}`;
    if (game.status !== 'pending') return { status: game.status as 'rated' | 'disputed', reason: null };

    await tx`
      insert into global_game_reports (game_id, player_id, result_key)
      values (${g.gameId}, ${reporter.playerId}, ${key})
      on conflict (game_id, player_id) do update set result_key = excluded.result_key`;

    const reports = await tx<{ steam_id: string; result_key: string }[]>`
      select p.steam_id, r.result_key from global_game_reports r join players p on p.id = r.player_id
      where r.game_id = ${g.gameId}`;
    // Every report agreeing with the first is the stored report; any other
    // key is a disagreement.
    const bySteam = new Map<string, GameReport>(
      reports.map((r) => [
        r.steam_id,
        r.result_key === game.result_key ? game.report : { ...game.report, teams: [] },
      ]),
    );
    const verdict = readyToRate(bySteam);
    if (verdict === 'disputed') {
      await tx`update global_games set status = 'disputed' where id = ${g.gameId}`;
      return { status: 'disputed', reason: null };
    }
    if (verdict === 'wait') return { status: 'pending', reason: null };

    const all = game.report.teams.flatMap((t) => t.players);
    const ids = await playerIds(tx, all);
    const teams = game.report.teams.map((t) => ({
      playerIds: t.players.map((s) => ids.get(s)!),
      place: t.place,
    }));
    const moved = await applyGlobal(tx, teams);
    for (const t of game.report.teams) {
      for (const s of t.players) {
        const id = ids.get(s)!;
        const m = moved.get(id)!;
        await tx`
          insert into global_game_players (game_id, player_id, team, place, rating_before, rating_after)
          values (${g.gameId}, ${id}, ${t.team}, ${t.place}, ${m.before}, ${m.after})`;
      }
    }
    await tx`update global_games set status = 'rated', rated_at = now() where id = ${g.gameId}`;
    return { status: 'rated', reason: null };
  }, 'global game report');
}

export async function expireGlobalGames(tx: Tx): Promise<void> {
  await tx`
    update global_games set status = 'expired'
    where status = 'pending' and created_at < now() - interval '1 hour' * ${GLOBAL_PENDING_H}`;
}

export async function lookupGlobal(
  steamIds: string[],
): Promise<{ steamId: string; rating: number; games: number; provisional: boolean }[]> {
  if (steamIds.length === 0) return [];
  const rows = await sql()<
    { steam_id: string; mu: number | null; sigma: number | null; games: number | null }[]
  >`
    select p.steam_id, g.mu, g.sigma, g.games
    from players p left join global_ratings g on g.player_id = p.id
    where p.steam_id in ${sql()(steamIds)}`;
  const by = new Map(rows.map((r) => [r.steam_id, r]));
  return steamIds.map((steamId) => {
    const r = by.get(steamId);
    const skill = r?.mu != null && r.sigma != null ? { mu: r.mu, sigma: r.sigma } : SKILL_DEFAULT;
    const games = r?.games ?? 0;
    return { steamId, rating: displayRating(skill), games, provisional: games < PROVISIONAL_GAMES };
  });
}
