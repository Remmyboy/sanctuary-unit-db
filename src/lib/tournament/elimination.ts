// Single and double elimination: generating the bracket, and deriving its
// state (who's in each match, what's playable, who's out, the champion and
// final places) from the stored results.

import type {
  EliminationBracket,
  EliminationMatch,
  MatchResult,
  Occupant,
  Placement,
  PlayerId,
  ResolvedMatch,
  Results,
  Slot,
} from './types';

export const nextPowerOfTwo = (n: number): number => {
  let size = 1;
  while (size < n) size *= 2;
  return size;
};

// Standard bracket order: seed 1 meets the lowest seed, and the top two seeds
// can only meet in the final. For 8: [1, 8, 4, 5, 2, 7, 3, 6]. Positions pair
// off two by two into the first round.
export function seedOrder(size: number): number[] {
  let order = [1];
  while (order.length < size) {
    const n = order.length * 2;
    order = order.flatMap((s) => [s, n + 1 - s]);
  }
  return order;
}

const seed = (s: number): Slot => ({ from: 'seed', seed: s });
const winnerOf = (match: string): Slot => ({ from: 'winner', match });
const loserOf = (match: string): Slot => ({ from: 'loser', match });

const roundsFor = (size: number): number => Math.log2(size);

// The upper bracket: shared by both formats. In single elimination its losers
// are out at their round's tier; in double elimination they drop down.
function upperBracket(size: number, prefix: string, tiered: boolean): EliminationMatch[] {
  const rounds = roundsFor(size);
  const order = seedOrder(size);
  const matches: EliminationMatch[] = [];
  for (let r = 1; r <= rounds; r++) {
    const count = size / 2 ** r;
    for (let i = 1; i <= count; i++) {
      const id = `${prefix}${r}-${i}`;
      const [a, b] =
        r === 1
          ? [seed(order[2 * i - 2]), seed(order[2 * i - 1])]
          : [winnerOf(`${prefix}${r - 1}-${2 * i - 1}`), winnerOf(`${prefix}${r - 1}-${2 * i}`)];
      matches.push({ id, side: 'winners', round: r, order: i, a, b, ...(tiered ? { loserTier: r } : {}) });
    }
  }
  return matches;
}

export interface EliminationOptions {
  thirdPlaceMatch?: boolean; // single elimination only; off by default
  grandFinalReset?: boolean; // double elimination only; on by default
}

export function singleElimination(players: number, options: EliminationOptions = {}): EliminationBracket {
  if (!Number.isInteger(players) || players < 2) throw new Error('need at least 2 players');
  const size = nextPowerOfTwo(players);
  const rounds = roundsFor(size);
  const matches = upperBracket(size, 'W', true);
  const final = matches[matches.length - 1];
  final.winnerTier = Infinity;
  if (options.thirdPlaceMatch && rounds >= 2) {
    // Semi-final losers play on, so they no longer finish at their round.
    for (const m of matches) if (m.round === rounds - 1) delete m.loserTier;
    matches.push({
      id: 'P3',
      side: 'third-place',
      round: 1,
      order: 1,
      a: loserOf(`W${rounds - 1}-1`),
      b: loserOf(`W${rounds - 1}-2`),
      loserTier: rounds - 1,
      winnerTier: rounds - 0.5,
    });
  }
  return { format: 'single', size, players, matches };
}

// Double elimination. For an upper bracket of R rounds the lower bracket has
// 2(R−1): odd rounds pair the lower bracket's own survivors (round 1 pairs the
// upper first-round losers), even rounds bring in the next upper round's
// losers. Drop-ins alternate direction so a dropped player doesn't meet the
// opponent they just played in the upper bracket again straight away.
export function doubleElimination(players: number, options: EliminationOptions = {}): EliminationBracket {
  if (!Number.isInteger(players) || players < 2) throw new Error('need at least 2 players');
  const size = nextPowerOfTwo(players);
  const rounds = roundsFor(size);
  const matches = upperBracket(size, 'W', false);
  const lowerRounds = 2 * (rounds - 1);

  let previous: string[] = []; // ids of the lower bracket's previous round
  for (let k = 1; k <= lowerRounds; k++) {
    const current: string[] = [];
    if (k === 1) {
      const count = size / 4;
      for (let i = 1; i <= count; i++) {
        const id = `L1-${i}`;
        matches.push({
          id,
          side: 'losers',
          round: 1,
          order: i,
          a: loserOf(`W1-${2 * i - 1}`),
          b: loserOf(`W1-${2 * i}`),
          loserTier: 1,
        });
        current.push(id);
      }
    } else if (k % 2 === 0) {
      const upperRound = k / 2 + 1;
      const count = previous.length;
      const reversed = (k / 2) % 2 === 1;
      for (let i = 1; i <= count; i++) {
        const id = `L${k}-${i}`;
        const dropFrom = reversed ? count + 1 - i : i;
        matches.push({
          id,
          side: 'losers',
          round: k,
          order: i,
          a: winnerOf(previous[i - 1]),
          b: loserOf(`W${upperRound}-${dropFrom}`),
          loserTier: k,
        });
        current.push(id);
      }
    } else {
      const count = previous.length / 2;
      for (let i = 1; i <= count; i++) {
        const id = `L${k}-${i}`;
        matches.push({
          id,
          side: 'losers',
          round: k,
          order: i,
          a: winnerOf(previous[2 * i - 2]),
          b: winnerOf(previous[2 * i - 1]),
          loserTier: k,
        });
        current.push(id);
      }
    }
    previous = current;
  }

  const upperFinal = `W${rounds}-1`;
  // With two players there's no lower bracket: the upper final's loser goes
  // straight to the grand final.
  const lowerChampion = lowerRounds > 0 ? winnerOf(previous[0]) : loserOf(upperFinal);
  matches.push({
    id: 'GF1',
    side: 'grand-final',
    round: 1,
    order: 1,
    a: winnerOf(upperFinal),
    b: lowerChampion,
  });
  if (options.grandFinalReset !== false) {
    matches.push({
      id: 'GF2',
      side: 'grand-final',
      round: 2,
      order: 1,
      a: winnerOf(upperFinal),
      b: lowerChampion,
      resetOf: 'GF1',
    });
  }
  // The grand finals carry no tiers: who finishes second depends on whether
  // the reset is played, so eliminationPlacements() works them out.
  return { format: 'double', size, players, matches };
}

const samePair = (r: MatchResult, a: PlayerId, b: PlayerId): boolean =>
  (r.a === a && r.b === b) || (r.a === b && r.b === a);

const isValidResult = (r: MatchResult, a: PlayerId, b: PlayerId): boolean =>
  samePair(r, a, b) && (r.winner === null || r.winner === a || r.winner === b);

export interface ResolvedBracket {
  matches: ResolvedMatch[];
  byId: Map<string, ResolvedMatch>;
  // Results that no longer fit their match (its players changed after an
  // override, or the match isn't playable any more). The server deletes these
  // and reverses their rating changes.
  stale: string[];
  champion: Occupant;
  complete: boolean;
}

// Derives the whole bracket from seeds and results. seeds[i] is seed i+1.
// Withdrawn players keep the results they already have, but any match of
// theirs that isn't decided yet treats their slot as empty: the opponent goes
// through on a walkover.
export function resolveElimination(
  bracket: EliminationBracket,
  seeds: readonly PlayerId[],
  results: Results,
  withdrawn: ReadonlySet<PlayerId> = new Set(),
): ResolvedBracket {
  const byId = new Map<string, ResolvedMatch>();
  const stale: string[] = [];

  const occupant = (slot: Slot): Occupant => {
    if (slot.from === 'seed') return slot.seed <= seeds.length ? seeds[slot.seed - 1] : null;
    const source = byId.get(slot.match);
    if (!source) throw new Error(`match ${slot.match} used before it is defined`);
    return slot.from === 'winner' ? source.winner : source.loser;
  };

  for (const match of bracket.matches) {
    let a = occupant(match.a);
    let b = occupant(match.b);
    const stored = results[match.id];
    const resolved: ResolvedMatch = { match, a, b, status: 'pending', winner: undefined, loser: undefined };

    if (match.resetOf) {
      const first = byId.get(match.resetOf);
      if (!first || first.status === 'pending' || first.status === 'ready') {
        resolved.status = 'pending';
        if (stored) stale.push(match.id);
        byId.set(match.id, resolved);
        continue;
      }
      // Needed only if the lower-bracket player won the first grand final.
      if (first.status !== 'done' || first.winner === null || first.winner !== first.b) {
        resolved.status = 'skipped';
        resolved.winner = first.winner;
        resolved.loser = first.loser;
        if (stored) stale.push(match.id);
        byId.set(match.id, resolved);
        continue;
      }
    }

    if (a && b && stored && isValidResult(stored, a, b)) {
      resolved.status = 'done';
      resolved.result = stored;
      resolved.winner = stored.winner;
      resolved.loser = stored.winner === null ? null : stored.winner === a ? b : a;
      byId.set(match.id, resolved);
      continue;
    }

    if (a && withdrawn.has(a)) {
      resolved.forfeitedBy = a;
      a = null;
    }
    if (b && withdrawn.has(b)) {
      resolved.forfeitedBy = b;
      b = null;
    }
    resolved.a = a;
    resolved.b = b;
    if (stored) stale.push(match.id);

    if (a === undefined || b === undefined) {
      byId.set(match.id, resolved);
      continue;
    }

    if (a === null && b === null) {
      resolved.status = 'void';
      resolved.winner = null;
      resolved.loser = null;
    } else if (a === null || b === null) {
      resolved.status = 'bye';
      resolved.winner = a ?? b;
      resolved.loser = null;
    } else {
      resolved.status = 'ready';
    }
    byId.set(match.id, resolved);
  }

  const matches = bracket.matches.map((m) => byId.get(m.id)!);
  let champion: Occupant;
  if (bracket.format === 'single') {
    const final = matches.find((m) => m.match.winnerTier === Infinity)!;
    champion = final.winner;
  } else {
    const gf2 = byId.get('GF2');
    const gf1 = byId.get('GF1')!;
    champion = gf2 && gf2.status !== 'skipped' ? gf2.winner : gf1.winner;
  }
  const complete = matches.every((m) => m.status !== 'pending' && m.status !== 'ready');
  return { matches, byId, stale, champion, complete };
}

// Matches that can be played now: both players known, no result yet.
export const playable = (resolved: ResolvedBracket): ResolvedMatch[] =>
  resolved.matches.filter((m) => m.status === 'ready');

// Final places, once the bracket is complete (empty before then: mid-bracket,
// how many players will tie with someone already out isn't known yet).
// Players knocked out at the same point share a place (3, 3, 5, 5, 5, 5…).
// Players removed by withdrawal or a double DQ before finishing share last
// place.
export function eliminationPlacements(
  bracket: EliminationBracket,
  resolved: ResolvedBracket,
  seeds: readonly PlayerId[],
): Placement[] {
  if (!resolved.complete) return [];
  const tier = new Map<PlayerId, number>();

  for (const m of resolved.matches) {
    if (m.status !== 'done' && m.status !== 'bye') continue;
    if (m.match.side === 'grand-final') continue;
    if (m.status === 'done' && m.winner === null) continue; // double DQ: both out, untiered
    if (m.loser && m.match.loserTier !== undefined) tier.set(m.loser, m.match.loserTier);
    if (m.winner && m.match.winnerTier !== undefined) tier.set(m.winner, m.match.winnerTier);
  }

  if (bracket.format === 'double') {
    const lowerRounds = 2 * (roundsFor(bracket.size) - 1);
    const gf1 = resolved.byId.get('GF1')!;
    const gf2 = resolved.byId.get('GF2');
    const deciding = gf2 && gf2.status !== 'skipped' ? gf2 : gf1;
    if (deciding.status === 'done' || deciding.status === 'bye') {
      if (deciding.winner) tier.set(deciding.winner, Infinity);
      if (deciding.loser) tier.set(deciding.loser, lowerRounds + 1);
    }
  }

  // Anyone dropped without a tier (withdrawn mid-bracket, double DQ) is out
  // at the bottom.
  for (const p of seeds) if (!tier.has(p)) tier.set(p, 0);

  const placed = [...tier.entries()];
  return placed
    .map(([player, t]) => ({
      player,
      place: 1 + placed.filter(([, other]) => other > t).length,
    }))
    .sort((x, y) => x.place - y.place || seeds.indexOf(x.player) - seeds.indexOf(y.player));
}
