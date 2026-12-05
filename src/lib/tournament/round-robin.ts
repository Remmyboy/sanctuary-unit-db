// Round robin: players split into groups, everyone in a group plays everyone
// else once. All matches are released together (the server decides that);
// the rounds here are just a sensible order to show them in.

import type { MatchResult, Pairing, PlayerId, Results, StandingRow } from './types';

// Snake-deals seeds into groups so each group gets an even spread:
// 4 groups → A1 B2 C3 D4, then D5 C6 B7 A8, …
export function splitIntoGroups(seeds: readonly PlayerId[], groups: number): PlayerId[][] {
  if (!Number.isInteger(groups) || groups < 1) throw new Error('need at least 1 group');
  if (seeds.length < groups * 2) throw new Error('every group needs at least 2 players');
  const out: PlayerId[][] = Array.from({ length: groups }, () => []);
  seeds.forEach((p, i) => {
    const lap = Math.floor(i / groups);
    const pos = i % groups;
    out[lap % 2 === 0 ? pos : groups - 1 - pos].push(p);
  });
  return out;
}

// The circle method: fix the first player, rotate the rest. An odd group gets
// a phantom player, and whoever meets it sits that round out (no match is
// generated for it; round robin has no bye points).
export function roundRobinSchedule(players: readonly PlayerId[], idPrefix = 'R'): Pairing[] {
  if (players.length < 2) throw new Error('need at least 2 players');
  const ring: (PlayerId | null)[] = [...players];
  if (ring.length % 2 === 1) ring.push(null);
  const n = ring.length;
  const pairings: Pairing[] = [];
  for (let round = 1; round < n; round++) {
    let order = 0;
    for (let i = 0; i < n / 2; i++) {
      const x = ring[i];
      const y = ring[n - 1 - i];
      if (x === null || y === null) continue;
      order++;
      // Alternate who's listed first so nobody is always "a".
      const [a, b] = (round + i) % 2 === 0 ? [x, y] : [y, x];
      pairings.push({ id: `${idPrefix}${round}-${order}`, round, a, b });
    }
    // rotate everyone but the first
    ring.splice(1, 0, ring.pop()!);
  }
  return pairings;
}

const emptyRow = (player: PlayerId): StandingRow => ({
  player,
  played: 0,
  wins: 0,
  losses: 0,
  gamesWon: 0,
  gamesLost: 0,
});

const resultFits = (r: MatchResult, p: Pairing): boolean =>
  ((r.a === p.a && r.b === p.b) || (r.a === p.b && r.b === p.a)) &&
  (r.winner === null || r.winner === p.a || r.winner === p.b);

const gamesFor = (r: MatchResult, player: PlayerId): [won: number, lost: number] =>
  r.a === player ? [r.aGames, r.bGames] : [r.bGames, r.aGames];

// Every match outcome a group's table counts: recorded results, plus a
// forfeit win for whoever was due to play a withdrawn player (no games).
function outcomes(
  pairings: readonly Pairing[],
  results: Results,
  withdrawn: ReadonlySet<PlayerId>,
): { pairing: Pairing; result: MatchResult }[] {
  const out: { pairing: Pairing; result: MatchResult }[] = [];
  for (const p of pairings) {
    if (p.b === null) continue;
    const r = results[p.id];
    if (r && resultFits(r, p)) {
      out.push({ pairing: p, result: r });
      continue;
    }
    const aOut = withdrawn.has(p.a);
    const bOut = withdrawn.has(p.b);
    if (aOut || bOut) {
      const winner = aOut && bOut ? null : aOut ? p.b : p.a;
      out.push({ pairing: p, result: { a: p.a, b: p.b, winner, aGames: 0, bGames: 0 } });
    }
  }
  return out;
}

// Group table. Ranked by match wins, then head-to-head wins among the players
// tied on wins, then game difference, then games won, then seed (the order
// `players` is given in).
export function roundRobinStandings(
  players: readonly PlayerId[],
  pairings: readonly Pairing[],
  results: Results,
  withdrawn: ReadonlySet<PlayerId> = new Set(),
): StandingRow[] {
  const rows = new Map(players.map((p) => [p, emptyRow(p)]));
  const played = outcomes(pairings, results, withdrawn);
  for (const { result } of played) {
    for (const player of [result.a, result.b]) {
      const row = rows.get(player);
      if (!row) continue;
      const [won, lost] = gamesFor(result, player);
      row.played++;
      row.gamesWon += won;
      row.gamesLost += lost;
      if (result.winner === player) row.wins++;
      else row.losses++;
    }
  }

  const seedIndex = new Map(players.map((p, i) => [p, i]));
  const byWins = new Map<number, PlayerId[]>();
  for (const row of rows.values()) byWins.set(row.wins, [...(byWins.get(row.wins) ?? []), row.player]);

  const headToHead = (player: PlayerId, tied: ReadonlySet<PlayerId>): number =>
    played.filter(({ result }) => result.winner === player && tied.has(result.a) && tied.has(result.b))
      .length;

  const h2h = new Map<PlayerId, number>();
  for (const tied of byWins.values()) {
    const set = new Set(tied);
    for (const p of tied) h2h.set(p, tied.length > 1 ? headToHead(p, set) : 0);
  }

  return [...rows.values()].sort(
    (x, y) =>
      y.wins - x.wins ||
      h2h.get(y.player)! - h2h.get(x.player)! ||
      y.gamesWon - y.gamesLost - (x.gamesWon - x.gamesLost) ||
      y.gamesWon - x.gamesWon ||
      seedIndex.get(x.player)! - seedIndex.get(y.player)!,
  );
}
