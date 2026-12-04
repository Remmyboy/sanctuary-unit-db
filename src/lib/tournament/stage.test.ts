import { describe, expect, it } from 'vitest';
import {
  DECIDED_STATES,
  stagePlacements,
  stageProblem,
  stageRounds,
  stageStandings,
  stageTables,
  syncStage,
  type StageMatch,
} from './stage';
import type { PlayerId } from './types';

const players = (n: number): PlayerId[] => Array.from({ length: n }, (_, i) => `p${i + 1}`);
const seedNo = (p: PlayerId): number => Number(p.slice(1));

// Finalises every open match, better seed winning 2–0 (or `pick`).
function finishOpen(rows: StageMatch[], pick?: (m: StageMatch) => PlayerId): StageMatch[] {
  return rows.map((m) => {
    if (m.state !== 'ready' || !m.a || !m.b) return m;
    const winner = pick ? pick(m) : seedNo(m.a) < seedNo(m.b) ? m.a : m.b;
    return { ...m, state: 'final', winner, aGames: winner === m.a ? 2 : 0, bGames: winner === m.b ? 2 : 0 };
  });
}

// Syncs and plays until the stage reports complete.
function runStage(
  format: Parameters<typeof syncStage>[0],
  settings: Parameters<typeof syncStage>[1],
  seeds: PlayerId[],
  withdrawn = new Set<PlayerId>(),
): StageMatch[] {
  let rows: StageMatch[] = [];
  for (let i = 0; i < 100; i++) {
    const sync = syncStage(format, settings, seeds, rows, withdrawn);
    rows = sync.rows;
    if (sync.complete) return rows;
    rows = finishOpen(rows);
  }
  throw new Error('stage never completed');
}

describe('syncStage: elimination', () => {
  it('starts a bracket with the first round open', () => {
    const { rows, reset, complete } = syncStage('single', {}, players(4), []);
    expect(reset).toEqual([]);
    expect(complete).toBe(false);
    expect(rows.filter((m) => m.state === 'ready').map((m) => [m.key, m.a, m.b])).toEqual([
      ['W1-1', 'p1', 'p4'],
      ['W1-2', 'p2', 'p3'],
    ]);
    expect(rows.find((m) => m.key === 'W2-1')!.state).toBe('pending');
  });

  it('keeps a report in progress across a re-sync', () => {
    const first = syncStage('single', {}, players(4), []).rows;
    const reported = first.map((m) => (m.key === 'W1-1' ? { ...m, state: 'reported' as const } : m));
    const again = syncStage('single', {}, players(4), reported);
    expect(again.rows.find((m) => m.key === 'W1-1')!.state).toBe('reported');
    expect(again.reset).toEqual([]);
  });

  it('plays double elimination to completion with a champion first in the table', () => {
    const seeds = players(6);
    const rows = runStage('double', {}, seeds);
    expect(stageTables('double', {}, seeds, rows)[0][0]).toBe('p1');
  });

  it('resets later matches whose players changed after an override', () => {
    const seeds = players(4);
    const done = runStage('single', {}, seeds);
    // Director flips the first semi to p4.
    const overridden = done.map((m) => (m.key === 'W1-1' ? { ...m, winner: 'p4', aGames: 0, bGames: 2 } : m));
    const sync = syncStage('single', {}, seeds, overridden);
    expect(sync.reset).toEqual(['W2-1']);
    const final = sync.rows.find((m) => m.key === 'W2-1')!;
    expect([final.a, final.b, final.state]).toEqual(['p4', 'p2', 'ready']);
  });

  it('resets a reported (not yet final) match when its players change', () => {
    const seeds = players(4);
    let rows = finishOpen(syncStage('single', {}, seeds, []).rows);
    rows = syncStage('single', {}, seeds, rows).rows.map((m) =>
      m.key === 'W2-1' ? { ...m, state: 'reported' as const } : m,
    );
    const overridden = rows.map((m) => (m.key === 'W1-2' ? { ...m, winner: 'p3', aGames: 0, bGames: 2 } : m));
    expect(syncStage('single', {}, seeds, overridden).reset).toEqual(['W2-1']);
  });

  it("turns a withdrawn player's next match into a forfeit", () => {
    const { rows } = syncStage('single', {}, players(4), [], new Set(['p4']));
    const m = rows.find((r) => r.key === 'W1-1')!;
    expect([m.state, m.winner]).toEqual(['forfeit', 'p1']);
  });

  it('carries the games over the right way round', () => {
    const seeds = players(2);
    const [row] = syncStage('single', {}, seeds, []).rows;
    const played = { ...row, state: 'final' as const, winner: 'p2', aGames: 1, bGames: 2 };
    const [again] = syncStage('single', {}, seeds, [played]).rows;
    expect([again.a, again.aGames, again.b, again.bGames]).toEqual(['p1', 1, 'p2', 2]);
  });
});

describe('syncStage: round robin', () => {
  it('opens every match at once across groups', () => {
    const { rows } = syncStage('round_robin', { groups: 2 }, players(8), []);
    expect(rows).toHaveLength(12); // two groups of 4: 6 each
    expect(rows.every((m) => m.state === 'ready')).toBe(true);
    expect(new Set(rows.map((m) => m.group))).toEqual(new Set([1, 2]));
  });

  it("forfeits a withdrawn player's unplayed matches but keeps played ones", () => {
    const seeds = players(3);
    const start = syncStage('round_robin', {}, seeds, []).rows;
    const played = finishOpen(start.slice(0, 1)).concat(start.slice(1));
    const { rows } = syncStage('round_robin', {}, seeds, played, new Set(['p3']));
    for (const m of rows.filter((r) => r.a === 'p3' || r.b === 'p3')) {
      if (m.key === played[0].key) expect(m.state).toBe('final');
      else expect([m.state, m.winner === 'p3']).toEqual(['forfeit', false]);
    }
  });

  it('ranks each group when complete', () => {
    const seeds = players(8);
    const rows = runStage('round_robin', { groups: 2 }, seeds);
    expect(stageTables('round_robin', { groups: 2 }, seeds, rows)).toEqual([
      ['p1', 'p4', 'p5', 'p8'],
      ['p2', 'p3', 'p6', 'p7'],
    ]);
  });
});

describe('syncStage: swiss', () => {
  it('pairs one round at a time and stops after the set number of rounds', () => {
    const seeds = players(8);
    const first = syncStage('swiss', {}, seeds, []);
    expect(first.rows).toHaveLength(4);
    expect(new Set(first.rows.map((m) => m.round))).toEqual(new Set([1]));

    // Round 1 half played: no round 2 yet.
    const half = finishOpen(first.rows.slice(0, 2)).concat(first.rows.slice(2));
    expect(syncStage('swiss', {}, seeds, half).rows).toHaveLength(4);

    const rows = runStage('swiss', {}, seeds);
    expect(Math.max(...rows.map((m) => m.round))).toBe(3);
    expect(rows.every((m) => DECIDED_STATES.includes(m.state))).toBe(true);
    expect(stageTables('swiss', {}, seeds, rows)[0][0]).toBe('p1');
  });

  it('gives a bye row with an odd field', () => {
    const { rows } = syncStage('swiss', {}, players(5), []);
    const bye = rows.find((m) => m.state === 'bye')!;
    expect([bye.a, bye.b, bye.winner]).toEqual(['p5', null, 'p5']);
  });

  it('leaves a withdrawn player out of later rounds', () => {
    const seeds = players(6);
    const r1 = finishOpen(syncStage('swiss', {}, seeds, []).rows);
    const { rows } = syncStage('swiss', {}, seeds, r1, new Set(['p2']));
    const r2 = rows.filter((m) => m.round === 2);
    expect(r2.flatMap((m) => [m.a, m.b])).not.toContain('p2');
  });
});

describe('stageRounds', () => {
  it('lists each side and round of a bracket', () => {
    expect(stageRounds('single', { thirdPlaceMatch: true }, 8)).toEqual([
      { side: 'winners', round: 1 },
      { side: 'winners', round: 2 },
      { side: 'winners', round: 3 },
      { side: 'third-place', round: 1 },
    ]);
    const double = stageRounds('double', {}, 8);
    expect(double.filter((r) => r.side === 'losers')).toHaveLength(4);
    expect(double.filter((r) => r.side === 'grand-final')).toHaveLength(2);
  });

  it('counts round robin rounds from the biggest group, and Swiss rounds from the setting', () => {
    expect(stageRounds('round_robin', { groups: 2 }, 7)).toHaveLength(3); // groups of 4 and 3 both take 3 rounds
    expect(stageRounds('swiss', { swissRounds: 5 }, 20)).toHaveLength(5);
    expect(stageRounds('swiss', {}, 20)).toHaveLength(5);
  });
});

describe('stageProblem', () => {
  it('catches settings that cannot run', () => {
    expect(stageProblem('single', {}, 1)).toBeTruthy();
    expect(stageProblem('round_robin', { groups: 4 }, 7)).toBeTruthy();
    expect(stageProblem('swiss', { swissRounds: 4 }, 4)).toBeTruthy();
    expect(stageProblem('double', {}, 16)).toBeNull();
  });
});

describe('stagePlacements', () => {
  it('shares places between groups by rank', () => {
    const seeds = players(6);
    const rows = runStage('round_robin', { groups: 2 }, seeds);
    // Groups (snake): p1 p4 p5 | p2 p3 p6; the better seed always wins.
    expect(stagePlacements('round_robin', { groups: 2 }, seeds, rows)).toEqual([
      { player: 'p1', place: 1 },
      { player: 'p2', place: 1 },
      { player: 'p4', place: 3 },
      { player: 'p3', place: 3 },
      { player: 'p5', place: 5 },
      { player: 'p6', place: 5 },
    ]);
  });

  it('gives elimination places only once the bracket is complete', () => {
    const seeds = players(4);
    const first = syncStage('single', {}, seeds, []).rows;
    expect(stagePlacements('single', {}, seeds, first)).toEqual([]);
    const done = runStage('single', {}, seeds);
    expect(stagePlacements('single', {}, seeds, done).map((p) => p.place)).toEqual([1, 2, 3, 3]);
  });
});

describe('stageStandings', () => {
  it('has live tables for groups and Swiss, none for brackets', () => {
    const seeds = players(4);
    const rows = finishOpen(syncStage('round_robin', {}, seeds, []).rows);
    const [table] = stageStandings('round_robin', {}, seeds, rows);
    expect(table.map((r) => r.played)).toEqual([3, 3, 3, 3]); // every match opens at once
    expect(table.map((r) => r.wins)).toEqual([3, 2, 1, 0]);
    expect(stageStandings('swiss', {}, seeds, syncStage('swiss', {}, seeds, []).rows)).toHaveLength(1);
    expect(stageStandings('single', {}, seeds, [])).toEqual([]);
  });
});
