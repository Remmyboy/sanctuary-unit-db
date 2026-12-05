import { describe, expect, it } from 'vitest';
import {
  doubleElimination,
  eliminationPlacements,
  playable,
  resolveElimination,
  seedOrder,
  singleElimination,
  type ResolvedBracket,
} from './elimination';
import type { EliminationBracket, MatchResult, PlayerId, Results } from './types';

const players = (n: number): PlayerId[] => Array.from({ length: n }, (_, i) => `p${i + 1}`);
const seedNo = (p: PlayerId): number => Number(p.slice(1));

const result = (
  a: PlayerId,
  b: PlayerId,
  winner: PlayerId | null,
  games: [number, number] = [2, 0],
): MatchResult => ({
  a,
  b,
  winner,
  aGames: winner === a ? games[0] : games[1],
  bGames: winner === a ? games[1] : games[0],
});

// Plays every open match until nothing is left, choosing winners with `pick`.
function playOut(
  bracket: EliminationBracket,
  seeds: PlayerId[],
  pick: (a: PlayerId, b: PlayerId, id: string) => PlayerId = (a, b) => (seedNo(a) < seedNo(b) ? a : b),
  start: Results = {},
): { results: Record<string, MatchResult>; resolved: ResolvedBracket; played: number } {
  const results: Record<string, MatchResult> = { ...start };
  let resolved = resolveElimination(bracket, seeds, results);
  let played = 0;
  for (let guard = 0; guard < 1000; guard++) {
    const open = playable(resolved);
    if (open.length === 0) break;
    for (const m of open) {
      results[m.match.id] = result(m.a!, m.b!, pick(m.a!, m.b!, m.match.id));
      played++;
    }
    resolved = resolveElimination(bracket, seeds, results);
  }
  return { results, resolved, played };
}

describe('seedOrder', () => {
  it('keeps the top seeds apart until the end', () => {
    expect(seedOrder(2)).toEqual([1, 2]);
    expect(seedOrder(4)).toEqual([1, 4, 2, 3]);
    expect(seedOrder(8)).toEqual([1, 8, 4, 5, 2, 7, 3, 6]);
  });

  it('pairs each first-round match to sum to size + 1', () => {
    const order = seedOrder(32);
    for (let i = 0; i < 32; i += 2) expect(order[i] + order[i + 1]).toBe(33);
  });
});

describe('singleElimination', () => {
  it('rejects fewer than two players', () => {
    expect(() => singleElimination(1)).toThrow();
  });

  it('builds size − 1 matches', () => {
    expect(singleElimination(8).matches).toHaveLength(7);
    expect(singleElimination(5).matches).toHaveLength(7); // bracket of 8 with byes
    expect(singleElimination(8, { thirdPlaceMatch: true }).matches).toHaveLength(8);
  });

  it('gives the top seeds the byes', () => {
    const seeds = players(5);
    const r = resolveElimination(singleElimination(5), seeds, {});
    const byes = r.matches.filter((m) => m.status === 'bye').map((m) => m.winner);
    expect(byes.sort()).toEqual(['p1', 'p2', 'p3']);
    // p4 v p5 is the only first-round game; p2 v p3 (both through on byes)
    // can already be played.
    expect(playable(r).map((m) => [m.a, m.b])).toEqual([
      ['p4', 'p5'],
      ['p2', 'p3'],
    ]);
  });

  it('crowns the favourite when the higher seed always wins, with standard places', () => {
    const bracket = singleElimination(8);
    const seeds = players(8);
    const { resolved, played } = playOut(bracket, seeds);
    expect(played).toBe(7);
    expect(resolved.complete).toBe(true);
    expect(resolved.champion).toBe('p1');
    expect(eliminationPlacements(bracket, resolved, seeds)).toEqual([
      { player: 'p1', place: 1 },
      { player: 'p2', place: 2 },
      { player: 'p3', place: 3 },
      { player: 'p4', place: 3 },
      { player: 'p5', place: 5 },
      { player: 'p6', place: 5 },
      { player: 'p7', place: 5 },
      { player: 'p8', place: 5 },
    ]);
  });

  it('separates 3rd and 4th with a 3rd-place match', () => {
    const bracket = singleElimination(4, { thirdPlaceMatch: true });
    const seeds = players(4);
    const { resolved } = playOut(bracket, seeds, (a, b, id) =>
      id === 'P3' ? (a === 'p4' ? a : b) : seedNo(a) < seedNo(b) ? a : b,
    );
    const places = eliminationPlacements(bracket, resolved, seeds);
    expect(places).toEqual([
      { player: 'p1', place: 1 },
      { player: 'p2', place: 2 },
      { player: 'p4', place: 3 },
      { player: 'p3', place: 4 },
    ]);
  });

  it('gives no places until the bracket is complete', () => {
    const bracket = singleElimination(4);
    const seeds = players(4);
    const r = resolveElimination(bracket, seeds, { 'W1-1': result('p1', 'p4', 'p1') });
    expect(eliminationPlacements(bracket, r, seeds)).toEqual([]);
  });
});

describe('doubleElimination', () => {
  it('has a lower bracket of 2(R − 1) rounds and a grand final with reset', () => {
    const b = doubleElimination(8);
    const lower = b.matches.filter((m) => m.side === 'losers');
    expect(Math.max(...lower.map((m) => m.round))).toBe(4);
    expect(lower.map((m) => m.round)).toEqual([1, 1, 2, 2, 3, 4]);
    expect(b.matches.filter((m) => m.side === 'grand-final').map((m) => m.id)).toEqual(['GF1', 'GF2']);
  });

  it('can turn the reset off', () => {
    expect(doubleElimination(8, { grandFinalReset: false }).matches.some((m) => m.id === 'GF2')).toBe(false);
  });

  it('skips the reset when the upper-bracket champion wins the grand final', () => {
    const bracket = doubleElimination(8);
    const seeds = players(8);
    const { resolved, played } = playOut(bracket, seeds);
    expect(resolved.complete).toBe(true);
    expect(resolved.byId.get('GF2')!.status).toBe('skipped');
    expect(resolved.champion).toBe('p1');
    expect(played).toBe(14); // 7 upper + 6 lower + 1 grand final
    expect(eliminationPlacements(bracket, resolved, seeds).map((p) => p.place)).toEqual([
      1, 2, 3, 4, 5, 5, 7, 7,
    ]);
  });

  it('plays the reset when the lower-bracket player wins the first grand final', () => {
    const bracket = doubleElimination(4);
    const seeds = players(4);
    // p2 beats p1 in GF1 (p2 came from the lower bracket), then p1 wins GF2.
    const { resolved } = playOut(bracket, seeds, (a, b, id) => {
      if (id === 'GF1') return a === 'p2' ? a : b;
      return seedNo(a) < seedNo(b) ? a : b;
    });
    expect(resolved.byId.get('GF2')!.status).toBe('done');
    expect(resolved.champion).toBe('p1');
    const places = eliminationPlacements(bracket, resolved, seeds);
    expect(places.slice(0, 2)).toEqual([
      { player: 'p1', place: 1 },
      { player: 'p2', place: 2 },
    ]);
  });

  it('works with two players: the upper final loser goes straight to the grand final', () => {
    const bracket = doubleElimination(2);
    const seeds = players(2);
    const { resolved } = playOut(bracket, seeds, (a, b, id) =>
      id === 'W1-1' ? (a === 'p2' ? a : b) : a === 'p1' ? a : b,
    );
    // p2 won the upper final, p1 then won GF1 and GF2.
    expect(resolved.champion).toBe('p1');
  });

  it('drops upper losers into the lower bracket in alternating order', () => {
    const b = doubleElimination(8);
    const l2 = b.matches.filter((m) => m.id.startsWith('L2-')).map((m) => m.b);
    expect(l2).toEqual([
      { from: 'loser', match: 'W2-2' },
      { from: 'loser', match: 'W2-1' },
    ]);
  });
});

describe('every size plays to a single champion', () => {
  for (let n = 2; n <= 33; n++) {
    it(`${n} players`, () => {
      const seeds = players(n);
      // An upset-heavy pick so lower-bracket and reset paths get exercised.
      const pick = (a: PlayerId, b: PlayerId, id: string) =>
        (seedNo(a) + seedNo(b) + id.length) % 3 === 0
          ? seedNo(a) > seedNo(b)
            ? a
            : b
          : seedNo(a) < seedNo(b)
            ? a
            : b;
      for (const bracket of [
        singleElimination(n),
        singleElimination(n, { thirdPlaceMatch: true }),
        doubleElimination(n),
      ]) {
        const { resolved } = playOut(bracket, seeds, pick);
        expect(resolved.complete).toBe(true);
        expect(resolved.champion).toBeTruthy();
        const places = eliminationPlacements(bracket, resolved, seeds);
        expect(places).toHaveLength(n);
        expect(places.filter((p) => p.place === 1)).toHaveLength(1);
        expect(places[0].player).toBe(resolved.champion);
      }
    });
  }
});

describe('byes in double elimination', () => {
  it('lets an empty lower-bracket slot pass the other player through', () => {
    const bracket = doubleElimination(5);
    const seeds = players(5);
    const r = resolveElimination(bracket, seeds, {});
    // p4 v p5 is the only real first-round game (W2-2 is p2 v p3, both
    // through on byes); its loser meets an empty lower-bracket slot.
    expect(playable(r).map((m) => m.match.id)).toEqual(['W1-2', 'W2-2']);
    const after = resolveElimination(bracket, seeds, { 'W1-2': result('p4', 'p5', 'p4') });
    expect(after.byId.get('L1-1')!.status).toBe('bye');
  });
});

describe('overrides and stale results', () => {
  it('reports later results that no longer fit after an earlier result changes', () => {
    const bracket = singleElimination(4);
    const seeds = players(4);
    const { results } = playOut(bracket, seeds);
    expect(resolveElimination(bracket, seeds, results).stale).toEqual([]);

    // Director flips the first semi: p4 beat p1 after all.
    const changed = { ...results, 'W1-1': result('p1', 'p4', 'p4') };
    const r = resolveElimination(bracket, seeds, changed);
    expect(r.stale).toEqual(['W2-1']); // the final was p1 v p2; now it's p4 v p2
    expect(r.byId.get('W2-1')!.status).toBe('ready');
    expect([r.byId.get('W2-1')!.a, r.byId.get('W2-1')!.b]).toEqual(['p4', 'p2']);
  });

  it('keeps a later result when the change leaves its players the same', () => {
    const bracket = singleElimination(4);
    const seeds = players(4);
    const { results } = playOut(bracket, seeds);
    // Only the score changes; the same player still wins.
    const changed = { ...results, 'W1-1': { ...results['W1-1'], aGames: 2, bGames: 1 } };
    expect(resolveElimination(bracket, seeds, changed).stale).toEqual([]);
  });

  it('marks a reset result stale when the first grand final is changed to need no reset', () => {
    const bracket = doubleElimination(4);
    const seeds = players(4);
    const { results } = playOut(bracket, seeds, (a, b, id) => {
      if (id === 'GF1') return a === 'p2' ? a : b;
      return seedNo(a) < seedNo(b) ? a : b;
    });
    const gf1 = results.GF1;
    const changed = { ...results, GF1: { ...gf1, winner: 'p1' } };
    const r = resolveElimination(bracket, seeds, changed);
    expect(r.stale).toEqual(['GF2']);
    expect(r.champion).toBe('p1');
  });
});

describe('withdrawals and double disqualifications', () => {
  it('gives the opponent a walkover when a player withdraws before playing', () => {
    const bracket = singleElimination(4);
    const seeds = players(4);
    const r = resolveElimination(bracket, seeds, {}, new Set(['p4']));
    expect(r.byId.get('W1-1')!.status).toBe('bye');
    expect(r.byId.get('W1-1')!.winner).toBe('p1');
  });

  it('keeps results a withdrawn player already has', () => {
    const bracket = singleElimination(4);
    const seeds = players(4);
    const results = { 'W1-1': result('p1', 'p4', 'p4') };
    const r = resolveElimination(bracket, seeds, results, new Set(['p4']));
    expect(r.byId.get('W1-1')!.status).toBe('done');
    expect(r.byId.get('W2-1')!.a).toBeNull(); // p4 won't play the final
  });

  it('withdrawn players share last place', () => {
    const bracket = singleElimination(4);
    const seeds = players(4);
    const withdrawn = new Set(['p4']);
    const r = resolveElimination(
      bracket,
      seeds,
      { 'W1-2': result('p2', 'p3', 'p2'), 'W2-1': result('p1', 'p2', 'p1') },
      withdrawn,
    );
    expect(r.complete).toBe(true);
    expect(eliminationPlacements(bracket, r, seeds)).toEqual([
      { player: 'p1', place: 1 },
      { player: 'p2', place: 2 },
      { player: 'p3', place: 3 },
      { player: 'p4', place: 4 },
    ]);
  });

  it('a double DQ sends nobody through', () => {
    const bracket = singleElimination(4);
    const seeds = players(4);
    const r = resolveElimination(bracket, seeds, {
      'W1-1': result('p1', 'p4', null),
      'W1-2': result('p2', 'p3', 'p2'),
    });
    expect(r.byId.get('W2-1')!.status).toBe('bye');
    expect(r.champion).toBe('p2');
    const places = eliminationPlacements(bracket, r, seeds);
    expect(places[0]).toEqual({ player: 'p2', place: 1 });
    // p3 lost a real match, so finishes above the two disqualified players.
    expect(places.find((p) => p.player === 'p3')!.place).toBe(2);
    expect(places.filter((p) => p.player === 'p1' || p.player === 'p4').map((p) => p.place)).toEqual([3, 3]);
  });

  it('ignores a result that names someone who is not in the match', () => {
    const bracket = singleElimination(4);
    const r = resolveElimination(bracket, players(4), { 'W1-1': result('p1', 'p3', 'p1') });
    expect(r.stale).toEqual(['W1-1']);
    expect(r.byId.get('W1-1')!.status).toBe('ready');
  });
});
