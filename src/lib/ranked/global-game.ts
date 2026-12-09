// Global-rating game reports (POST /api/v2/ratings/game): parsing,
// eligibility, and when enough clients agree for the game to be rated.

export interface GameTeam {
  team: number;
  place: number;
  players: string[]; // Steam ids
}

export interface GameReport {
  gameId: string;
  buildId: number | null;
  durationS: number;
  teams: GameTeam[];
  hasAi: boolean;
  gameplayMods: boolean;
  victory: string;
}

export const GLOBAL_MIN_DURATION_S = 300;
export const GLOBAL_MAX_PLAYERS = 16;
export const GLOBAL_PENDING_H = 24;

const STEAM_ID = /^\d{17}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseGameReport(raw: unknown): GameReport | string {
  const d = raw as Record<string, unknown> | null;
  if (!d || typeof d !== 'object') return 'body';
  if (typeof d.gameId !== 'string' || !UUID.test(d.gameId)) return 'gameId';
  const buildId = d.buildId === undefined || d.buildId === null ? null : d.buildId;
  if (buildId !== null && (typeof buildId !== 'number' || !Number.isInteger(buildId) || buildId < 0))
    return 'buildId';
  if (typeof d.durationS !== 'number' || !Number.isFinite(d.durationS) || d.durationS < 0) return 'durationS';
  if (!Array.isArray(d.teams) || d.teams.length === 0 || d.teams.length > GLOBAL_MAX_PLAYERS) return 'teams';
  const teams: GameTeam[] = [];
  for (const t of d.teams as unknown[]) {
    const x = t as Record<string, unknown> | null;
    if (!x || typeof x !== 'object') return 'teams';
    if (typeof x.team !== 'number' || !Number.isInteger(x.team)) return 'teams.team';
    if (typeof x.place !== 'number' || !Number.isInteger(x.place) || x.place < 1) return 'teams.place';
    if (
      !Array.isArray(x.players) ||
      x.players.length === 0 ||
      !x.players.every((p) => typeof p === 'string' && STEAM_ID.test(p))
    ) {
      return 'teams.players';
    }
    teams.push({ team: x.team, place: x.place, players: x.players as string[] });
  }
  if (typeof d.hasAi !== 'boolean') return 'hasAi';
  if (typeof d.gameplayMods !== 'boolean') return 'gameplayMods';
  if (typeof d.victory !== 'string' || d.victory.length > 40) return 'victory';
  return {
    gameId: d.gameId.toLowerCase(),
    buildId: buildId as number | null,
    durationS: Math.round(d.durationS),
    teams,
    hasAi: d.hasAi,
    gameplayMods: d.gameplayMods,
    victory: d.victory,
  };
}

// Why a game can't be rated, or null when it can.
export function ineligibleReason(g: GameReport): string | null {
  const players = g.teams.flatMap((t) => t.players);
  if (g.hasAi) return 'ai';
  if (g.gameplayMods) return 'gameplay_mods';
  if (g.victory !== 'standard') return 'victory';
  if (g.durationS < GLOBAL_MIN_DURATION_S) return 'too_short';
  if (players.length < 2 || players.length > GLOBAL_MAX_PLAYERS) return 'player_count';
  if (new Set(players).size !== players.length) return 'duplicate_player';
  if (new Set(g.teams.map((t) => t.team)).size !== g.teams.length) return 'duplicate_team';
  if (g.teams.length < 2) return 'one_team';
  return null;
}

// A canonical form of who played on which team and how they placed: two
// clients' reports describe the same result exactly when these match.
export function resultKey(g: GameReport): string {
  return [...g.teams]
    .map((t) => `${t.place}:${[...t.players].sort().join(',')}`)
    .sort()
    .join('|');
}

// The game is rated once players from at least two different teams sent the
// same result.
export function readyToRate(reportsBySteamId: Map<string, GameReport>): 'rate' | 'wait' | 'disputed' {
  const reports = [...reportsBySteamId.values()];
  if (reports.length === 0) return 'wait';
  const key = resultKey(reports[0]);
  if (reports.some((r) => resultKey(r) !== key)) return 'disputed';
  const g = reports[0];
  const teamOf = new Map(g.teams.flatMap((t) => t.players.map((p) => [p, t.team] as const)));
  const teams = new Set(
    [...reportsBySteamId.keys()].map((s) => teamOf.get(s)).filter((t) => t !== undefined),
  );
  return teams.size >= 2 ? 'rate' : 'wait';
}
