// A stage as the database stores it: rows of matches, each with the players
// the engine last put there, a state, and (once it stands) a result.
//
// syncStage() is the one place stored rows meet the engine. Given a stage's
// seeds, its stored rows and who has withdrawn, it returns the rows as they
// should now be, and which stored rows lost what they held: a result or
// report whose players changed after an override, for the server to clear
// (reversing ratings) before writing the new rows. Pure, so it's tested here
// and the server only diffs and writes.

import {
  doubleElimination,
  eliminationPlacements,
  resolveElimination,
  singleElimination,
  type ResolvedBracket,
} from './elimination';
import { roundRobinSchedule, roundRobinStandings, splitIntoGroups } from './round-robin';
import { defaultSwissRounds, pairSwissRound, swissStandings, type SwissMatch } from './swiss';
import type {
  EliminationBracket,
  MatchResult,
  Pairing,
  Placement,
  PlayerId,
  Results,
  StandingRow,
} from './types';

export type StageFormat = 'single' | 'double' | 'round_robin' | 'swiss';

export const STAGE_FORMATS: StageFormat[] = ['single', 'double', 'round_robin', 'swiss'];

export interface StageSettings {
  thirdPlaceMatch?: boolean; // single
  grandFinalReset?: boolean; // double (default on)
  groups?: number; // round robin (default 1)
  swissRounds?: number; // swiss (default ⌈log₂ n⌉)
  advance?: number; // players per group going through to the next stage
  bestOf?: number; // default best-of for this stage's rounds
}

// pending:  waiting on an earlier match
// ready:    both players known, to be played
// reported: one player reported, waiting on the other (or auto-confirm)
// disputed: the other player disagreed; the director decides
// final:    the result stands
// bye / void / skipped / forfeit: decided without a game
export type MatchState =
  'pending' | 'ready' | 'reported' | 'disputed' | 'final' | 'bye' | 'void' | 'skipped' | 'forfeit';

export interface StageMatch {
  key: string;
  side: string; // 'winners' | 'losers' | 'grand-final' | 'third-place' | 'main'
  round: number;
  order: number;
  group: number | null; // 1-based, round robin only
  a: PlayerId | null;
  b: PlayerId | null;
  state: MatchState;
  winner: PlayerId | null; // final: null = double DQ; bye/forfeit: who went through
  aGames: number;
  bGames: number;
}

// States a match is still open in (shown to players, counted as overdue).
export const OPEN_STATES: readonly MatchState[] = ['ready', 'reported', 'disputed'];

// States whose result the next match depends on.
export const DECIDED_STATES: readonly MatchState[] = ['final', 'bye', 'void', 'skipped', 'forfeit'];

export interface StageSync {
  rows: StageMatch[];
  // Keys of stored rows whose result, report or schedule no longer applies
  // (their players changed). The server reverses and clears those first.
  reset: string[];
  complete: boolean;
}

const finalResult = (m: StageMatch): MatchResult | null =>
  m.state === 'final' && m.a && m.b
    ? { a: m.a, b: m.b, winner: m.winner, aGames: m.aGames, bGames: m.bGames }
    : null;

const blank = (
  key: string,
  side: string,
  round: number,
  order: number,
  group: number | null,
): Omit<StageMatch, 'a' | 'b' | 'state' | 'winner'> => ({
  key,
  side,
  round,
  order,
  group,
  aGames: 0,
  bGames: 0,
});

// Carries a still-open stored row over when its players haven't changed:
// a report or dispute in progress survives a re-sync.
const keepOpen = (stored: StageMatch | undefined, a: PlayerId, b: PlayerId): MatchState =>
  stored && stored.a === a && stored.b === b && (stored.state === 'reported' || stored.state === 'disputed')
    ? stored.state
    : 'ready';

const samePlayers = (x: StageMatch, y: StageMatch): boolean => x.a === y.a && x.b === y.b;

const holdsSomething = (m: StageMatch): boolean =>
  m.state === 'final' || m.state === 'reported' || m.state === 'disputed' || (m.a !== null && m.b !== null);

export function buildBracket(
  format: 'single' | 'double',
  players: number,
  settings: StageSettings,
): EliminationBracket {
  return format === 'single'
    ? singleElimination(players, { thirdPlaceMatch: settings.thirdPlaceMatch })
    : doubleElimination(players, { grandFinalReset: settings.grandFinalReset });
}

function syncElimination(
  format: 'single' | 'double',
  settings: StageSettings,
  seeds: readonly PlayerId[],
  stored: Map<string, StageMatch>,
  withdrawn: ReadonlySet<PlayerId>,
): StageSync & { resolved: ResolvedBracket } {
  const bracket = buildBracket(format, seeds.length, settings);
  const results: Record<string, MatchResult> = {};
  for (const m of stored.values()) {
    const r = finalResult(m);
    if (r) results[m.key] = r;
  }
  const resolved = resolveElimination(bracket, seeds, results, withdrawn);
  const rows: StageMatch[] = resolved.matches.map((rm) => {
    const base = blank(rm.match.id, rm.match.side, rm.match.round, rm.match.order, null);
    const a = rm.a ?? null;
    const b = rm.b ?? null;
    switch (rm.status) {
      case 'done': {
        const r = rm.result!;
        const [aGames, bGames] = r.a === a ? [r.aGames, r.bGames] : [r.bGames, r.aGames];
        return { ...base, a, b, state: 'final', winner: rm.winner ?? null, aGames, bGames };
      }
      case 'ready':
        return { ...base, a, b, state: keepOpen(stored.get(rm.match.id), a!, b!), winner: null };
      case 'bye':
        return { ...base, a, b, state: rm.forfeitedBy ? 'forfeit' : 'bye', winner: rm.winner ?? null };
      case 'void':
        return { ...base, a, b, state: rm.forfeitedBy ? 'forfeit' : 'void', winner: null };
      case 'skipped':
        return { ...base, a: null, b: null, state: 'skipped', winner: null };
      default:
        return { ...base, a, b, state: 'pending', winner: null };
    }
  });

  const reset = new Set(resolved.stale);
  for (const row of rows) {
    const old = stored.get(row.key);
    if (old && holdsSomething(old) && !samePlayers(old, row)) reset.add(row.key);
  }
  return { rows, reset: [...reset], complete: resolved.complete, resolved };
}

// Round robin pairings for the whole stage, fixed when it starts.
export function roundRobinPairings(
  seeds: readonly PlayerId[],
  settings: StageSettings,
): (Pairing & { group: number })[] {
  const groups = splitIntoGroups(seeds, settings.groups ?? 1);
  return groups.flatMap((players, g) =>
    roundRobinSchedule(players, `G${g + 1}-R`).map((p) => ({ ...p, group: g + 1 })),
  );
}

// A match nobody can play any more because a player withdrew: a forfeit win
// for the other (or nobody, if both are gone).
function forfeitFor(
  a: PlayerId,
  b: PlayerId | null,
  withdrawn: ReadonlySet<PlayerId>,
): PlayerId | null | undefined {
  const aOut = withdrawn.has(a);
  const bOut = b !== null && withdrawn.has(b);
  if (!aOut && !bOut) return undefined;
  if (aOut && (bOut || b === null)) return null;
  return aOut ? b : a;
}

function syncRoundRobin(
  settings: StageSettings,
  seeds: readonly PlayerId[],
  stored: Map<string, StageMatch>,
  withdrawn: ReadonlySet<PlayerId>,
): StageSync {
  const rows: StageMatch[] = roundRobinPairings(seeds, settings).map((p) => {
    const base = blank(p.id, 'main', p.round, Number(p.id.split('-').at(-1)), p.group);
    const b = p.b!;
    const old = stored.get(p.id);
    const result = old && samePlayers(old, { ...old, a: p.a, b }) ? finalResult(old) : null;
    if (result)
      return {
        ...base,
        a: p.a,
        b,
        state: 'final',
        winner: result.winner,
        aGames: result.aGames,
        bGames: result.bGames,
      };
    const forfeit = forfeitFor(p.a, b, withdrawn);
    if (forfeit !== undefined) return { ...base, a: p.a, b, state: 'forfeit', winner: forfeit };
    return { ...base, a: p.a, b, state: keepOpen(old, p.a, b), winner: null };
  });
  return { rows, reset: [], complete: rows.every((r) => DECIDED_STATES.includes(r.state)) };
}

function swissHistory(rows: readonly StageMatch[]): SwissMatch[] {
  const history: SwissMatch[] = [];
  for (const m of rows) {
    if (!m.a) continue;
    if (m.state === 'bye') history.push({ round: m.round, a: m.a, b: null });
    else if ((m.state === 'final' || m.state === 'forfeit') && m.b) {
      history.push({
        round: m.round,
        a: m.a,
        b: m.b,
        result: { a: m.a, b: m.b, winner: m.winner, aGames: m.aGames, bGames: m.bGames },
      });
    }
  }
  return history;
}

function syncSwiss(
  settings: StageSettings,
  seeds: readonly PlayerId[],
  stored: Map<string, StageMatch>,
  withdrawn: ReadonlySet<PlayerId>,
): StageSync {
  const totalRounds = settings.swissRounds ?? defaultSwissRounds(seeds.length);
  // Stored rows are the pairings so far; only unplayed ones can change (to a
  // forfeit, when a player withdraws).
  const rows: StageMatch[] = [...stored.values()].map((m) => {
    if (DECIDED_STATES.includes(m.state) || !m.a || !m.b) return m;
    const forfeit = forfeitFor(m.a, m.b, withdrawn);
    return forfeit === undefined ? m : { ...m, state: 'forfeit', winner: forfeit, aGames: 0, bGames: 0 };
  });

  const active = seeds.filter((p) => !withdrawn.has(p));
  const lastRound = rows.reduce((max, m) => Math.max(max, m.round), 0);
  const roundDone = rows.filter((m) => m.round === lastRound).every((m) => DECIDED_STATES.includes(m.state));
  if (roundDone && lastRound < totalRounds && active.length >= 2) {
    const round = lastRound + 1;
    for (const p of pairSwissRound(active, swissHistory(rows), round)) {
      const order = p.b === null ? 0 : Number(p.id.split('-').at(-1));
      const base = blank(p.id, 'main', round, order, null);
      rows.push(
        p.b === null
          ? { ...base, a: p.a, b: null, state: 'bye', winner: p.a }
          : { ...base, a: p.a, b: p.b, state: 'ready', winner: null },
      );
    }
  }
  const complete =
    active.length < 2
      ? rows.every((m) => DECIDED_STATES.includes(m.state))
      : rows.length > 0 &&
        rows.every((m) => DECIDED_STATES.includes(m.state)) &&
        rows.reduce((max, m) => Math.max(max, m.round), 0) >= totalRounds;
  return { rows, reset: [], complete };
}

// The rows a stage should hold now. Stored rows come from the database
// (empty when the stage is just starting); `withdrawn` is everyone removed
// from the tournament.
export function syncStage(
  format: StageFormat,
  settings: StageSettings,
  seeds: readonly PlayerId[],
  storedRows: readonly StageMatch[],
  withdrawn: ReadonlySet<PlayerId> = new Set(),
): StageSync {
  const stored = new Map(storedRows.map((m) => [m.key, m]));
  switch (format) {
    case 'single':
    case 'double': {
      const { rows, reset, complete } = syncElimination(format, settings, seeds, stored, withdrawn);
      return { rows, reset, complete };
    }
    case 'round_robin':
      return syncRoundRobin(settings, seeds, stored, withdrawn);
    case 'swiss':
      return syncSwiss(settings, seeds, stored, withdrawn);
  }
}

// Live standings for a round-robin stage (one table per group) or a Swiss
// stage (one table). Elimination stages have none: their bracket is the view.
export function stageStandings(
  format: StageFormat,
  settings: StageSettings,
  seeds: readonly PlayerId[],
  rows: readonly StageMatch[],
  withdrawn: ReadonlySet<PlayerId> = new Set(),
): StandingRow[][] {
  if (format === 'swiss') return [swissStandings(seeds, swissHistory(rows))];
  if (format !== 'round_robin') return [];
  const groups = splitIntoGroups(seeds, settings.groups ?? 1);
  return groups.map((players, g) => {
    const groupRows = rows.filter((m) => m.group === g + 1);
    const pairings: Pairing[] = groupRows.map((m) => ({ id: m.key, round: m.round, a: m.a!, b: m.b }));
    const results: Results = Object.fromEntries(
      groupRows.flatMap((m) =>
        (m.state === 'final' || m.state === 'forfeit') && m.a && m.b
          ? [[m.key, { a: m.a, b: m.b, winner: m.winner, aGames: m.aGames, bGames: m.bGames }]]
          : [],
      ),
    );
    return roundRobinStandings(players, pairings, results, withdrawn);
  });
}

// The stage's final order, as one table per group (elimination and Swiss
// have one group). Elimination tables come from final places; until the
// stage is complete they're empty.
export function stageTables(
  format: StageFormat,
  settings: StageSettings,
  seeds: readonly PlayerId[],
  rows: readonly StageMatch[],
  withdrawn: ReadonlySet<PlayerId> = new Set(),
): PlayerId[][] {
  if (format === 'single' || format === 'double') {
    return [stagePlacements(format, settings, seeds, rows, withdrawn).map((p) => p.player)];
  }
  return stageStandings(format, settings, seeds, rows, withdrawn).map((t) => t.map((r) => r.player));
}

// Places within a stage. Elimination: shared by players knocked out at the
// same point, and only once the bracket is complete. Groups: players with the
// same rank in different groups share a place (both group winners are 1st).
export function stagePlacements(
  format: StageFormat,
  settings: StageSettings,
  seeds: readonly PlayerId[],
  rows: readonly StageMatch[],
  withdrawn: ReadonlySet<PlayerId> = new Set(),
): Placement[] {
  if (format === 'single' || format === 'double') {
    const stored = new Map(rows.map((m) => [m.key, m]));
    const { resolved } = syncElimination(format, settings, seeds, stored, withdrawn);
    return eliminationPlacements(buildBracket(format, seeds.length, settings), resolved, seeds);
  }
  const tables = stageStandings(format, settings, seeds, rows, withdrawn);
  const out: Placement[] = [];
  const longest = Math.max(0, ...tables.map((t) => t.length));
  for (let rank = 0; rank < longest; rank++) {
    const place = out.length + 1;
    for (const t of tables) if (t[rank]) out.push({ player: t[rank].player, place });
  }
  return out;
}

export interface RoundSlot {
  side: string;
  round: number;
}

// The rounds a stage will have for this many players: what the director
// sets a best-of, deadline and maps for.
export function stageRounds(format: StageFormat, settings: StageSettings, players: number): RoundSlot[] {
  if (players < 2) return [];
  if (format === 'single' || format === 'double') {
    const bracket = buildBracket(format, players, settings);
    const seen = new Set<string>();
    const out: RoundSlot[] = [];
    for (const m of bracket.matches) {
      const k = `${m.side}:${m.round}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ side: m.side, round: m.round });
    }
    return out;
  }
  const rounds =
    format === 'swiss'
      ? (settings.swissRounds ?? defaultSwissRounds(players))
      : Math.max(
          ...splitIntoGroups(
            Array.from({ length: players }, (_, i) => String(i)),
            settings.groups ?? 1,
          ).map((g) => (g.length % 2 === 0 ? g.length - 1 : g.length)),
        );
  return Array.from({ length: rounds }, (_, i) => ({ side: 'main', round: i + 1 }));
}

// Checks a stage's settings against the number of players it will have.
// Returns a reason it can't run, or null.
export function stageProblem(format: StageFormat, settings: StageSettings, players: number): string | null {
  if (players < 2) return 'A stage needs at least 2 players.';
  if (format === 'round_robin') {
    const groups = settings.groups ?? 1;
    if (!Number.isInteger(groups) || groups < 1) return 'Round robin needs at least 1 group.';
    if (players < groups * 2) return `${groups} groups need at least ${groups * 2} players.`;
  }
  if (format === 'swiss' && settings.swissRounds !== undefined) {
    if (!Number.isInteger(settings.swissRounds) || settings.swissRounds < 1)
      return 'Swiss needs at least 1 round.';
    if (settings.swissRounds >= players)
      return `Swiss with ${players} players can't run ${settings.swissRounds} rounds without rematches.`;
  }
  return null;
}
