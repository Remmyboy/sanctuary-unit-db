// Swiss: a fixed number of rounds; each round pairs players on the same score
// who haven't met. Rounds run in lockstep: the next round is paired only once
// every match of the current one is decided.

import type { MatchResult, Pairing, PlayerId, StandingRow } from './types';

// Enough rounds to separate one unbeaten player: ⌈log₂ n⌉.
export const defaultSwissRounds = (players: number): number => Math.max(1, Math.ceil(Math.log2(players)));

// A decided Swiss match: b null = a bye (worth a win, no games, no opponent).
export interface SwissMatch {
  round: number;
  a: PlayerId;
  b: PlayerId | null;
  result?: MatchResult; // absent for byes
}

interface Tally {
  points: number;
  wins: number;
  losses: number;
  gamesWon: number;
  gamesLost: number;
  played: number;
  opponents: PlayerId[];
  hadBye: boolean;
}

function tally(players: readonly PlayerId[], history: readonly SwissMatch[]): Map<PlayerId, Tally> {
  const t = new Map<PlayerId, Tally>();
  const get = (p: PlayerId): Tally => {
    let row = t.get(p);
    if (!row) {
      row = {
        points: 0,
        wins: 0,
        losses: 0,
        gamesWon: 0,
        gamesLost: 0,
        played: 0,
        opponents: [],
        hadBye: false,
      };
      t.set(p, row);
    }
    return row;
  };
  for (const p of players) get(p);
  for (const m of history) {
    if (m.b === null) {
      const row = get(m.a);
      row.hadBye = true;
      row.points++;
      row.wins++;
      continue;
    }
    if (!m.result) continue;
    const r = m.result;
    for (const [me, them] of [
      [m.a, m.b],
      [m.b, m.a],
    ] as const) {
      const row = get(me);
      row.played++;
      row.opponents.push(them);
      const [won, lost] = r.a === me ? [r.aGames, r.bGames] : [r.bGames, r.aGames];
      row.gamesWon += won;
      row.gamesLost += lost;
      if (r.winner === me) {
        row.points++;
        row.wins++;
      } else row.losses++;
    }
  }
  return t;
}

// The table: points (byes count as a win), then Buchholz (the sum of your
// opponents' points, a bye adding nothing), then game difference, then seed.
// `seeds` is everyone who started the stage, best seed first, withdrawn
// players included: their points still count towards their opponents'
// Buchholz.
export function swissStandings(seeds: readonly PlayerId[], history: readonly SwissMatch[]): StandingRow[] {
  const t = tally(seeds, history);
  const seedIndex = new Map(seeds.map((p, i) => [p, i]));
  const rows: StandingRow[] = seeds.map((player) => {
    const row = t.get(player)!;
    return {
      player,
      played: row.played,
      wins: row.wins,
      losses: row.losses,
      gamesWon: row.gamesWon,
      gamesLost: row.gamesLost,
      points: row.points,
      buchholz: row.opponents.reduce((sum, o) => sum + (t.get(o)?.points ?? 0), 0),
    };
  });
  return rows.sort(
    (x, y) =>
      y.points! - x.points! ||
      y.buchholz! - x.buchholz! ||
      y.gamesWon - y.gamesLost - (x.gamesWon - x.gamesLost) ||
      seedIndex.get(x.player)! - seedIndex.get(y.player)!,
  );
}

// Pairs the next round. `active` is who's still playing (withdrawn players
// left out), in seed order. With an odd count the lowest-ranked player who
// hasn't had a bye sits out with a win. Everyone else is paired within their
// score group, top half against bottom half (1v3, 2v4 in a group of four),
// with no rematches; if no pairing without rematches exists at all, the
// fewest rematches the search finds are allowed rather than stalling.
export function pairSwissRound(
  active: readonly PlayerId[],
  history: readonly SwissMatch[],
  round: number,
  idPrefix = 'S',
): Pairing[] {
  if (active.length < 2) throw new Error('need at least 2 players to pair');
  const t = tally(active, history);
  const seedIndex = new Map(active.map((p, i) => [p, i]));
  const ranked = [...active].sort(
    (x, y) => t.get(y)!.points - t.get(x)!.points || seedIndex.get(x)! - seedIndex.get(y)!,
  );

  let bye: PlayerId | null = null;
  if (ranked.length % 2 === 1) {
    const fresh = ranked.filter((p) => !t.get(p)!.hadBye);
    const pool = fresh.length > 0 ? fresh : ranked;
    bye = pool[pool.length - 1];
    ranked.splice(ranked.indexOf(bye), 1);
  }

  const points = (p: PlayerId): number => t.get(p)!.points;
  const met = (x: PlayerId, y: PlayerId): boolean => t.get(x)!.opponents.includes(y);

  // Each player's ideal opponent: the player half a score group below them.
  const groupOf = new Map<number, PlayerId[]>();
  for (const p of ranked) groupOf.set(points(p), [...(groupOf.get(points(p)) ?? []), p]);
  const target = (p: PlayerId): number => {
    const group = groupOf.get(points(p))!;
    return ranked.indexOf(p) + Math.floor(group.length / 2);
  };

  const solve = (allowRematch: boolean): [PlayerId, PlayerId][] | null => {
    const paired = new Set<PlayerId>();
    const out: [PlayerId, PlayerId][] = [];
    let steps = 0;
    const search = (): boolean => {
      if (++steps > 200_000) return false; // give up on pathological cases
      const first = ranked.find((p) => !paired.has(p));
      if (first === undefined) return true;
      paired.add(first);
      const ideal = target(first);
      const options = ranked
        .filter((p) => !paired.has(p) && (allowRematch || !met(first, p)))
        .sort(
          (x, y) =>
            Math.abs(points(first) - points(x)) - Math.abs(points(first) - points(y)) ||
            Math.abs(ranked.indexOf(x) - ideal) - Math.abs(ranked.indexOf(y) - ideal) ||
            ranked.indexOf(x) - ranked.indexOf(y),
        );
      for (const opponent of options) {
        paired.add(opponent);
        out.push([first, opponent]);
        if (search()) return true;
        out.pop();
        paired.delete(opponent);
      }
      paired.delete(first);
      return false;
    };
    return search() ? out : null;
  };

  const pairs = solve(false) ?? solve(true);
  if (!pairs) throw new Error('could not pair this round');

  const pairings: Pairing[] = pairs.map(([a, b], i) => ({ id: `${idPrefix}${round}-${i + 1}`, round, a, b }));
  if (bye !== null) pairings.push({ id: `${idPrefix}${round}-bye`, round, a: bye, b: null });
  return pairings;
}
