// Moving players from one stage to the next: the top N of each group go
// through, seeded for the next stage. The director always reviews this
// order and can change it before confirming; this is only the starting point.

import { nextPowerOfTwo, seedOrder } from './elimination';
import type { PlayerId } from './types';

// The seeds (1-based) that meet in the first round of an elimination bracket
// for this many players. Byes are left out.
export function firstRoundPairs(players: number): [number, number][] {
  const order = seedOrder(nextPowerOfTwo(players));
  const pairs: [number, number][] = [];
  for (let i = 0; i < order.length; i += 2) {
    const [x, y] = [order[i], order[i + 1]];
    if (x <= players && y <= players) pairs.push([x, y]);
  }
  return pairs;
}

// Cross-group seeding. groups[g] is group g's final table, best first.
// Players are ordered by finishing position (every group winner, then every
// runner-up, …), groups in order within a position. When the next stage is an
// elimination bracket, swaps within a finishing position then try to keep
// players from the same group apart in the first round.
export function advanceFromGroups(
  groups: readonly (readonly PlayerId[])[],
  perGroup: number,
  nextIsElimination: boolean,
): PlayerId[] {
  if (!Number.isInteger(perGroup) || perGroup < 1)
    throw new Error('at least 1 player must advance per group');
  const seeds: PlayerId[] = [];
  const groupOf = new Map<PlayerId, number>();
  const tierOf = new Map<PlayerId, number>();
  for (let tier = 0; tier < perGroup; tier++) {
    groups.forEach((table, g) => {
      const player = table[tier];
      if (player === undefined) return;
      seeds.push(player);
      groupOf.set(player, g);
      tierOf.set(player, tier);
    });
  }
  if (!nextIsElimination || groups.length < 2) return seeds;

  const pairs = firstRoundPairs(seeds.length);
  const clashes = (): number =>
    pairs.filter(([x, y]) => groupOf.get(seeds[x - 1]) === groupOf.get(seeds[y - 1])).length;

  // Greedy: for each clash, try swapping the lower-seeded player with another
  // of the same finishing position; keep any swap that reduces clashes.
  for (let pass = 0; pass < seeds.length; pass++) {
    let improved = false;
    for (const [, y] of pairs) {
      const before = clashes();
      if (before === 0) return seeds;
      const i = y - 1;
      for (let j = 0; j < seeds.length; j++) {
        if (j === i || tierOf.get(seeds[j]) !== tierOf.get(seeds[i])) continue;
        [seeds[i], seeds[j]] = [seeds[j], seeds[i]];
        if (clashes() < before) {
          improved = true;
          break;
        }
        [seeds[i], seeds[j]] = [seeds[j], seeds[i]];
      }
    }
    if (!improved) break;
  }
  return seeds;
}

// A single group (or a whole Swiss / elimination stage) advancing: just the
// top N of its final order.
export const advanceTop = (table: readonly PlayerId[], count: number): PlayerId[] => table.slice(0, count);
