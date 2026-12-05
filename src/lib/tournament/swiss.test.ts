import { describe, expect, it } from 'vitest';
import { defaultSwissRounds, pairSwissRound, swissStandings, type SwissMatch } from './swiss';
import type { Pairing, PlayerId } from './types';

const players = (n: number): PlayerId[] => Array.from({ length: n }, (_, i) => `p${i + 1}`);
const seedNo = (p: PlayerId): number => Number(p.slice(1));

// Decides a round's pairings: the better seed wins unless `upset` says otherwise.
const decide = (round: Pairing[], upset: (a: PlayerId, b: PlayerId) => boolean = () => false): SwissMatch[] =>
  round.map((p) => {
    if (p.b === null) return { round: p.round, a: p.a, b: null };
    const fav = seedNo(p.a) < seedNo(p.b) ? p.a : p.b;
    const dog = fav === p.a ? p.b : p.a;
    const winner = upset(p.a, p.b) ? dog : fav;
    return {
      round: p.round,
      a: p.a,
      b: p.b,
      result: { a: p.a, b: p.b, winner, aGames: winner === p.a ? 2 : 1, bGames: winner === p.a ? 1 : 2 },
    };
  });

const pairsOf = (round: Pairing[]) => round.map((p) => [p.a, p.b]);

describe('defaultSwissRounds', () => {
  it('is ⌈log₂ n⌉', () => {
    expect(defaultSwissRounds(2)).toBe(1);
    expect(defaultSwissRounds(8)).toBe(3);
    expect(defaultSwissRounds(9)).toBe(4);
    expect(defaultSwissRounds(32)).toBe(5);
  });
});

describe('pairSwissRound', () => {
  it('pairs round 1 top half against bottom half', () => {
    expect(pairsOf(pairSwissRound(players(8), [], 1))).toEqual([
      ['p1', 'p5'],
      ['p2', 'p6'],
      ['p3', 'p7'],
      ['p4', 'p8'],
    ]);
  });

  it('gives the bye to the lowest seed, and never the same player twice', () => {
    const field = players(5);
    const r1 = pairSwissRound(field, [], 1);
    expect(r1.find((p) => p.b === null)!.a).toBe('p5');
    const history = decide(r1);
    const r2 = pairSwissRound(field, history, 2);
    const bye2 = r2.find((p) => p.b === null)!.a;
    expect(bye2).not.toBe('p5');
  });

  it('pairs within score groups and avoids rematches', () => {
    const field = players(8);
    const r1 = pairSwissRound(field, [], 1);
    const h1 = decide(r1);
    const r2 = pairSwissRound(field, h1, 2);
    // Winners p1–p4 play each other, losers p5–p8 play each other.
    for (const p of r2) {
      const winners = ['p1', 'p2', 'p3', 'p4'];
      expect(winners.includes(p.a)).toBe(winners.includes(p.b!));
    }
    const h2 = [...h1, ...decide(r2)];
    const r3 = pairSwissRound(field, h2, 3);
    const met = new Set(h2.map((m) => [m.a, m.b].sort().join('-')));
    for (const p of r3) expect(met.has([p.a, p.b].sort().join('-'))).toBe(false);
  });

  it('never repeats a pairing over a full event, for every field size', () => {
    for (let n = 2; n <= 24; n++) {
      const field = players(n);
      let history: SwissMatch[] = [];
      const rounds = defaultSwissRounds(n);
      for (let round = 1; round <= rounds; round++) {
        const pairs = pairSwissRound(field, history, round);
        const inRound = pairs.flatMap((p) => (p.b ? [p.a, p.b] : [p.a]));
        expect(new Set(inRound).size).toBe(n); // everyone exactly once
        history = [...history, ...decide(pairs, (a, b) => (seedNo(a) * seedNo(b) + round) % 4 === 0)];
      }
      const keys = history.filter((m) => m.b).map((m) => [m.a, m.b].sort().join('-'));
      if (n > 2) expect(new Set(keys).size).toBe(keys.length);
    }
  });

  it('leaves withdrawn players out of future rounds', () => {
    const field = players(6);
    const h1 = decide(pairSwissRound(field, [], 1));
    const active = field.filter((p) => p !== 'p2');
    const r2 = pairSwissRound(active, h1, 2);
    expect(r2.flatMap((p) => [p.a, p.b])).not.toContain('p2');
    expect(r2.find((p) => p.b === null)).toBeDefined(); // now odd: someone sits out
  });

  it('allows a rematch rather than failing when there is no other way', () => {
    const field = players(2);
    const h1 = decide(pairSwissRound(field, [], 1));
    expect(pairsOf(pairSwissRound(field, h1, 2))).toEqual([['p1', 'p2']]);
  });
});

describe('swissStandings', () => {
  it('ranks on points, then Buchholz, then game difference, then seed', () => {
    const field = players(4);
    // R1: p1 beats p3, p2 beats p4. R2: p1 beats p2, p3 beats p4.
    const history: SwissMatch[] = [
      { round: 1, a: 'p1', b: 'p3', result: { a: 'p1', b: 'p3', winner: 'p1', aGames: 2, bGames: 0 } },
      { round: 1, a: 'p2', b: 'p4', result: { a: 'p2', b: 'p4', winner: 'p2', aGames: 2, bGames: 0 } },
      { round: 2, a: 'p1', b: 'p2', result: { a: 'p1', b: 'p2', winner: 'p1', aGames: 2, bGames: 0 } },
      { round: 2, a: 'p3', b: 'p4', result: { a: 'p3', b: 'p4', winner: 'p3', aGames: 2, bGames: 1 } },
    ];
    const table = swissStandings(field, history);
    expect(table.map((r) => [r.player, r.points, r.buchholz])).toEqual([
      ['p1', 2, 2], // opponents p3 (1) + p2 (1)
      ['p2', 1, 2], // p4 (0) + p1 (2); games 2–2
      ['p3', 1, 2], // p1 (2) + p4 (0); same Buchholz, worse games (2–3)
      ['p4', 0, 2],
    ]);
  });

  it('counts a bye as a win with no Buchholz', () => {
    const table = swissStandings(
      ['p1', 'p2', 'p3'],
      [
        { round: 1, a: 'p3', b: null },
        { round: 1, a: 'p1', b: 'p2', result: { a: 'p1', b: 'p2', winner: 'p1', aGames: 2, bGames: 0 } },
      ],
    );
    expect(table.find((r) => r.player === 'p3')).toMatchObject({ points: 1, buchholz: 0, played: 0 });
  });

  it('scores a double DQ as a loss for both', () => {
    const table = swissStandings(
      ['p1', 'p2'],
      [{ round: 1, a: 'p1', b: 'p2', result: { a: 'p1', b: 'p2', winner: null, aGames: 0, bGames: 0 } }],
    );
    expect(table.map((r) => r.points)).toEqual([0, 0]);
  });
});
