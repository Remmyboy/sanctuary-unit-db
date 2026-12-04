import { describe, expect, it } from 'vitest';
import { roundRobinSchedule, roundRobinStandings, splitIntoGroups } from './round-robin';
import type { MatchResult, Pairing, PlayerId } from './types';

const players = (n: number): PlayerId[] => Array.from({ length: n }, (_, i) => `p${i + 1}`);

const win = (p: Pairing, winner: PlayerId, games: [number, number] = [2, 0]): MatchResult => ({
  a: p.a,
  b: p.b!,
  winner,
  aGames: winner === p.a ? games[0] : games[1],
  bGames: winner === p.a ? games[1] : games[0],
});

const findPairing = (schedule: Pairing[], x: PlayerId, y: PlayerId): Pairing =>
  schedule.find((p) => (p.a === x && p.b === y) || (p.a === y && p.b === x))!;

describe('splitIntoGroups', () => {
  it('snake-deals seeds so groups are balanced', () => {
    expect(splitIntoGroups(players(8), 4)).toEqual([
      ['p1', 'p8'],
      ['p2', 'p7'],
      ['p3', 'p6'],
      ['p4', 'p5'],
    ]);
    expect(splitIntoGroups(players(6), 2)).toEqual([
      ['p1', 'p4', 'p5'],
      ['p2', 'p3', 'p6'],
    ]);
  });

  it('refuses groups smaller than two', () => {
    expect(() => splitIntoGroups(players(5), 3)).toThrow();
  });
});

describe('roundRobinSchedule', () => {
  for (const n of [2, 3, 4, 5, 6, 7, 8, 11]) {
    it(`pairs everyone exactly once for ${n} players, nobody twice in a round`, () => {
      const schedule = roundRobinSchedule(players(n));
      expect(schedule).toHaveLength((n * (n - 1)) / 2);
      const seen = new Set<string>();
      for (const p of schedule) {
        const key = [p.a, p.b].sort().join('-');
        expect(seen.has(key)).toBe(false);
        seen.add(key);
      }
      const rounds = new Set(schedule.map((p) => p.round));
      expect(rounds.size).toBe(n % 2 === 0 ? n - 1 : n);
      for (const r of rounds) {
        const inRound = schedule.filter((p) => p.round === r).flatMap((p) => [p.a, p.b]);
        expect(new Set(inRound).size).toBe(inRound.length);
      }
      expect(new Set(schedule.map((p) => p.id)).size).toBe(schedule.length);
    });
  }
});

describe('roundRobinStandings', () => {
  it('ranks by match wins, then game difference, then seed', () => {
    const group = players(3);
    const s = roundRobinSchedule(group);
    const results = {
      [findPairing(s, 'p1', 'p2').id]: win(findPairing(s, 'p1', 'p2'), 'p2'),
      [findPairing(s, 'p1', 'p3').id]: win(findPairing(s, 'p1', 'p3'), 'p1'),
      [findPairing(s, 'p2', 'p3').id]: win(findPairing(s, 'p2', 'p3'), 'p2'),
    };
    const table = roundRobinStandings(group, s, results);
    expect(table.map((r) => [r.player, r.wins, r.losses])).toEqual([
      ['p2', 2, 0],
      ['p1', 1, 1],
      ['p3', 0, 2],
    ]);
  });

  it('breaks a two-way tie on head-to-head before game difference', () => {
    const group = players(4);
    const s = roundRobinSchedule(group);
    const r = (x: PlayerId, y: PlayerId, w: PlayerId, g: [number, number] = [2, 0]) => {
      const p = findPairing(s, x, y);
      return [p.id, win(p, w, g)] as const;
    };
    // p1 and p2 both finish 2–1. p2 beat p1 head-to-head, but p1 has the
    // better game difference: head-to-head wins.
    const results = Object.fromEntries([
      r('p1', 'p2', 'p2', [2, 1]),
      r('p1', 'p3', 'p1', [3, 0]),
      r('p1', 'p4', 'p1', [3, 0]),
      r('p2', 'p3', 'p3', [2, 1]),
      r('p2', 'p4', 'p2', [2, 1]),
      r('p3', 'p4', 'p4'),
    ]);
    const table = roundRobinStandings(group, s, results);
    expect(table.slice(0, 2).map((x) => x.player)).toEqual(['p2', 'p1']);
  });

  it('falls back to game difference in a three-way tie where head-to-head is circular', () => {
    const group = players(3);
    const s = roundRobinSchedule(group);
    const r = (x: PlayerId, y: PlayerId, w: PlayerId, g: [number, number]) => {
      const p = findPairing(s, x, y);
      return [p.id, win(p, w, g)] as const;
    };
    const results = Object.fromEntries([
      r('p1', 'p2', 'p1', [2, 1]),
      r('p2', 'p3', 'p2', [2, 0]),
      r('p3', 'p1', 'p3', [2, 0]),
    ]);
    // Each 1–1. Game diff: p1 2−3 = −1, p2 3−2 = +1, p3 2−2 = 0.
    expect(roundRobinStandings(group, s, results).map((x) => x.player)).toEqual(['p2', 'p3', 'p1']);
  });

  it("forfeits a withdrawn player's unplayed matches", () => {
    const group = players(3);
    const s = roundRobinSchedule(group);
    const p12 = findPairing(s, 'p1', 'p2');
    const table = roundRobinStandings(group, s, { [p12.id]: win(p12, 'p1') }, new Set(['p3']));
    expect(table.map((r) => [r.player, r.wins, r.losses, r.gamesWon])).toEqual([
      ['p1', 2, 0, 2],
      ['p2', 1, 1, 0],
      ['p3', 0, 2, 0],
    ]);
  });

  it('ignores a result between the wrong players', () => {
    const group = players(3);
    const s = roundRobinSchedule(group);
    const p12 = findPairing(s, 'p1', 'p2');
    const table = roundRobinStandings(group, s, {
      [p12.id]: { a: 'p1', b: 'p3', winner: 'p1', aGames: 2, bGames: 0 },
    });
    expect(table.every((r) => r.played === 0)).toBe(true);
  });
});
