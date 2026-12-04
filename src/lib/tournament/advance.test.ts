import { describe, expect, it } from 'vitest';
import { advanceFromGroups, advanceTop, firstRoundPairs } from './advance';

describe('firstRoundPairs', () => {
  it('lists the seeds that meet in the first round, without byes', () => {
    expect(firstRoundPairs(4)).toEqual([
      [1, 4],
      [2, 3],
    ]);
    expect(firstRoundPairs(6)).toEqual([
      [4, 5],
      [3, 6],
    ]);
  });
});

describe('advanceFromGroups', () => {
  const groupOf = (p: string) => p[0]; // 'A1' → group A

  const clashes = (seeds: string[]) =>
    firstRoundPairs(seeds.length).filter(([x, y]) => groupOf(seeds[x - 1]) === groupOf(seeds[y - 1])).length;

  it('orders by finishing position, group winners first', () => {
    const seeds = advanceFromGroups(
      [
        ['A1', 'A2', 'A3'],
        ['B1', 'B2', 'B3'],
      ],
      2,
      false,
    );
    expect(seeds).toEqual(['A1', 'B1', 'A2', 'B2']);
  });

  it('keeps same-group players apart in the first round of a bracket', () => {
    for (const groups of [2, 3, 4, 5, 6, 8]) {
      for (const perGroup of [2, 3, 4]) {
        const tables = Array.from({ length: groups }, (_, g) =>
          Array.from({ length: 4 }, (_, i) => `${String.fromCharCode(65 + g)}${i + 1}`),
        );
        const seeds = advanceFromGroups(tables, perGroup, true);
        expect(seeds).toHaveLength(groups * perGroup);
        // Group winners keep the top seeds.
        expect(seeds.slice(0, groups).every((p) => p.endsWith('1'))).toBe(true);
        if (perGroup === 2) expect(clashes(seeds)).toBe(0);
      }
    }
  });

  it('pairs group winners against runners-up from other groups', () => {
    const seeds = advanceFromGroups(
      [
        ['A1', 'A2'],
        ['B1', 'B2'],
      ],
      2,
      true,
    );
    // 1 v 4 and 2 v 3
    const pairs = firstRoundPairs(4).map(([x, y]) => [seeds[x - 1], seeds[y - 1]]);
    for (const [x, y] of pairs) expect(groupOf(x)).not.toBe(groupOf(y));
  });

  it('copes with a group shorter than the advance count', () => {
    expect(advanceFromGroups([['A1', 'A2'], ['B1']], 2, false)).toEqual(['A1', 'B1', 'A2']);
  });
});

describe('advanceTop', () => {
  it('takes the top N', () => {
    expect(advanceTop(['a', 'b', 'c'], 2)).toEqual(['a', 'b']);
  });
});
