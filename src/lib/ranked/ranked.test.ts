import { describe, expect, it } from 'vitest';
import { divisionStep, parseRankLabel, rankAtStep, rankLabel, LADDER_STEPS, type Rank } from './tiers';
import { applyLp, lpChange, rankFromMmr, rankMmr, titanDecay } from './lp';
import { DEFAULT_SETTINGS as S, parseSettings, settingsProblems } from './settings';
import { GLICKO_DEFAULT, expectedScore, rateGame, softReset } from './glicko2';
import { SKILL_DEFAULT, displayRating, rateTeams } from './openskill';
import { recordDodge, lockedUntil } from './dodges';
import { pairPlayers, searchRange } from './pairing';
import { settle, type MatchReport } from './reports';
import { ineligibleReason, parseGameReport, readyToRate, type GameReport } from './global-game';
import { activeSeason, checkSeason, nextSeason, rankedLaunched } from './season';

const r = (label: string, lp: number): Rank => ({ ...parseRankLabel(label)!, lp });

describe('tiers', () => {
  it('numbers the ladder from Hedgehog III to Titan', () => {
    expect(divisionStep(r('Hedgehog III', 0))).toBe(0);
    expect(divisionStep(r('Hedgehog I', 0))).toBe(2);
    expect(divisionStep(r('Gimlet III', 0))).toBe(3);
    expect(divisionStep(r('Babel I', 0))).toBe(17);
    expect(divisionStep(r('Titan', 0))).toBe(LADDER_STEPS);
  });
  it('round-trips labels', () => {
    for (let s = 0; s <= LADDER_STEPS; s++) {
      const at = rankAtStep(s);
      expect(divisionStep(at)).toBe(s);
      expect(parseRankLabel(rankLabel(at))).toEqual(at);
    }
    expect(parseRankLabel('Titan II')).toBeNull();
    expect(parseRankLabel('Paladin')).toBeNull();
    expect(parseRankLabel('Bronze I')).toBeNull();
  });
});

describe('LP', () => {
  it('wins more and loses less when MMR is ahead of the rank', () => {
    const rank = r('Paladin II', 50);
    const even = rankMmr(rank, S);
    expect(lpChange(true, even, rank, S)).toBe(S.lpBase);
    expect(lpChange(false, even, rank, S)).toBe(-S.lpBase);
    expect(lpChange(true, even + 200, rank, S)).toBe(S.lpBase + S.lpSpread);
    expect(lpChange(false, even + 200, rank, S)).toBe(-(S.lpBase - S.lpSpread));
    expect(lpChange(true, even - 200, rank, S)).toBe(S.lpBase - S.lpSpread);
  });

  it('promotes at 100 and carries the rest', () => {
    const out = applyLp(r('Paladin II', 90), 22, 0, S);
    expect(rankLabel(out.rank)).toBe('Paladin I');
    expect(out.rank.lp).toBe(12);
    expect(out.promoted).toBe(true);
    expect(out.protectedGames).toBe(0);
  });

  it('protects a new tier, but not a new division', () => {
    const up = applyLp(r('Paladin I', 95), 20, 0, S);
    expect(rankLabel(up.rank)).toBe('Leviathan III');
    expect(up.protectedGames).toBe(S.protectedGames);
    // A loss at 0 LP while protected keeps the tier.
    const held = applyLp({ ...up.rank, lp: 0 }, -20, up.protectedGames, S);
    expect(rankLabel(held.rank)).toBe('Leviathan III');
    expect(held.demoted).toBe(false);
    expect(held.protectedGames).toBe(S.protectedGames - 1);
    // Out of protection, it demotes.
    const down = applyLp({ ...up.rank, lp: 0 }, -20, 0, S);
    expect(rankLabel(down.rank)).toBe('Paladin I');
    expect(down.rank.lp).toBe(S.demoteLp);
    expect(down.demoted).toBe(true);
  });

  it('floors LP at 0 and demotes only from 0', () => {
    const a = applyLp(r('Quasar II', 10), -22, 0, S);
    expect(rankLabel(a.rank)).toBe('Quasar II');
    expect(a.rank.lp).toBe(0);
    const b = applyLp(a.rank, -22, 0, S);
    expect(rankLabel(b.rank)).toBe('Quasar III');
    expect(b.rank.lp).toBe(S.demoteLp);
  });

  it('never drops below Hedgehog III', () => {
    const out = applyLp(r('Hedgehog III', 0), -30, 0, S);
    expect(rankLabel(out.rank)).toBe('Hedgehog III');
    expect(out.rank.lp).toBe(0);
  });

  it('enters Titan from Babel I and keeps LP uncapped there', () => {
    const t = applyLp(r('Babel I', 90), 25, 0, S);
    expect(rankLabel(t.rank)).toBe('Titan');
    expect(t.rank.lp).toBe(15);
    const high = applyLp(r('Titan', 480), 25, 0, S);
    expect(high.rank.lp).toBe(505);
    expect(high.promoted).toBe(false);
  });

  it('drops out of Titan to Babel I below 0 LP', () => {
    const out = applyLp(r('Titan', 10), -25, 0, S);
    expect(rankLabel(out.rank)).toBe('Babel I');
    expect(out.rank.lp).toBe(S.demoteLp);
    expect(out.demoted).toBe(true);
  });

  it('places from MMR, capped', () => {
    expect(rankLabel(rankFromMmr(0, S))).toBe('Hedgehog III');
    const mid = rankFromMmr(S.mmrBase + 7.5 * S.mmrPerDivision, S);
    expect(rankLabel(mid)).toBe('Paladin II');
    expect(mid.lp).toBe(50);
    const capped = rankFromMmr(3000, S, 11);
    expect(rankLabel(capped)).toBe('Leviathan I');
    expect(capped.lp).toBe(0);
    const titan = rankFromMmr(S.mmrBase + 19 * S.mmrPerDivision, S);
    expect(rankLabel(titan)).toBe('Titan');
    expect(titan.lp).toBe(100);
  });

  it('decays Titan LP after the idle window, once per day', () => {
    const DAY = 86_400_000;
    const titan = r('Titan', 100);
    expect(titanDecay(titan, 0, null, 13 * DAY, 14, 25)).toBeNull();
    expect(titanDecay(titan, 0, null, 15.5 * DAY, 14, 25)).toEqual({ lp: 75, appliedThroughMs: 15 * DAY });
    expect(titanDecay(titan, 0, 15 * DAY, 15.5 * DAY, 14, 25)).toBeNull();
    expect(titanDecay(titan, 0, null, 30 * DAY, 14, 25)?.lp).toBe(0);
    expect(titanDecay(r('Babel I', 50), 0, null, 30 * DAY, 14, 25)).toBeNull();
  });
});

describe('settings', () => {
  it('falls back per key', () => {
    const s = parseSettings({ lpBase: 30, acceptS: 'x', lockoutMinutes: [] });
    expect(s.lpBase).toBe(30);
    expect(s.acceptS).toBe(S.acceptS);
    expect(s.lockoutMinutes).toEqual(S.lockoutMinutes);
    expect(settingsProblems(S)).toEqual([]);
    expect(settingsProblems({ ...S, lpBase: 0 })).toHaveLength(1);
  });
});

describe('Glicko-2', () => {
  it('matches Glickman’s worked example direction and size', () => {
    const me = { rating: 1500, rd: 200, vol: 0.06 };
    const won = rateGame(me, { rating: 1400, rd: 30, vol: 0.06 }, 1);
    expect(won.rating).toBeGreaterThan(1500);
    expect(won.rd).toBeLessThan(200);
    const lost = rateGame(me, { rating: 1400, rd: 30, vol: 0.06 }, 0);
    expect(lost.rating).toBeLessThan(1500);
    // An upset moves more than an expected result.
    const upset = rateGame(me, { rating: 1800, rd: 50, vol: 0.06 }, 1).rating - 1500;
    const expected = rateGame(me, { rating: 1200, rd: 50, vol: 0.06 }, 1).rating - 1500;
    expect(upset).toBeGreaterThan(expected);
    expect(expectedScore(GLICKO_DEFAULT, GLICKO_DEFAULT)).toBeCloseTo(0.5);
  });
  it('soft-resets toward the mean', () => {
    const out = softReset({ rating: 1900, rd: 60, vol: 0.06 }, 0.5, 150);
    expect(out.rating).toBe(1700);
    expect(out.rd).toBe(150);
  });
});

describe('OpenSkill', () => {
  it('rates 1v1, teams and FFA', () => {
    const [[w], [l]] = rateTeams([
      { players: [SKILL_DEFAULT], place: 1 },
      { players: [SKILL_DEFAULT], place: 2 },
    ]);
    expect(w.mu).toBeGreaterThan(SKILL_DEFAULT.mu);
    expect(l.mu).toBeLessThan(SKILL_DEFAULT.mu);
    expect(w.sigma).toBeLessThan(SKILL_DEFAULT.sigma);
    expect(displayRating(SKILL_DEFAULT)).toBe(1000);

    const ffa = rateTeams([
      { players: [SKILL_DEFAULT], place: 1 },
      { players: [SKILL_DEFAULT], place: 2 },
      { players: [SKILL_DEFAULT], place: 3 },
    ]);
    expect(ffa[0][0].mu).toBeGreaterThan(ffa[1][0].mu);
    expect(ffa[1][0].mu).toBeGreaterThan(ffa[2][0].mu);

    const team = rateTeams([
      { players: [SKILL_DEFAULT, SKILL_DEFAULT], place: 1 },
      { players: [SKILL_DEFAULT, SKILL_DEFAULT], place: 2 },
    ]);
    expect(team[0][0].mu).toBeCloseTo(team[0][1].mu);
    expect(team[0][0].mu).toBeGreaterThan(SKILL_DEFAULT.mu);
  });
});

describe('dodges', () => {
  it('forgives two, then locks out on a ladder, and resets after a quiet day', () => {
    let d = recordDodge(null, 0, S);
    expect(d.offenses).toBe(1);
    expect(lockedUntil(d, 0)).toBeNull();
    d = recordDodge(d, 1000, S);
    expect(lockedUntil(d, 1000)).toBeNull();
    d = recordDodge(d, 2000, S);
    expect(d.lockedUntilMs).toBe(2000 + 60_000);
    d = recordDodge(d, 3000, S);
    expect(d.lockedUntilMs).toBe(3000 + 5 * 60_000);
    for (let i = 0; i < 5; i++) d = recordDodge(d, 4000 + i, S);
    expect(d.lockedUntilMs).toBe(4004 + 60 * 60_000);
    const later = recordDodge(d, 4004 + 25 * 3_600_000, S);
    expect(later.offenses).toBe(1);
  });
});

describe('pairing', () => {
  it('pairs close MMRs on the same build, widening with time', () => {
    const now = 600_000;
    const c = (playerId: string, mmr: number, joinedMs: number, buildId = 1) => ({
      playerId,
      mmr,
      buildId,
      joinedMs,
    });
    expect(pairPlayers([c('a', 1500, now), c('b', 1550, now)], now, S)).toEqual([['a', 'b']]);
    expect(pairPlayers([c('a', 1500, now), c('b', 1700, now)], now, S)).toEqual([]);
    // Both waited 4 minutes: range 300.
    expect(searchRange(now - 240_000, now, S)).toBe(300);
    expect(pairPlayers([c('a', 1500, now - 240_000), c('b', 1700, now - 240_000)], now, S)).toEqual([
      ['a', 'b'],
    ]);
    // Different builds never pair.
    expect(pairPlayers([c('a', 1500, now), c('b', 1500, now, 2)], now, S)).toEqual([]);
    // The longest waiter takes the closest.
    expect(pairPlayers([c('a', 1500, 0), c('b', 1590, now), c('c', 1510, now)], now, S)).toEqual([
      ['a', 'c'],
    ]);
  });
});

describe('settling reports', () => {
  const rep = (playerId: string, winnerId: string | null, extra: Partial<MatchReport> = {}): MatchReport => ({
    playerId,
    winnerId,
    durationS: 900,
    endReason: 'commander_killed',
    checksum: null,
    ...extra,
  });
  it('applies the rules from the spec', () => {
    expect(settle([], 120)).toEqual({ kind: 'wait' });
    expect(settle([rep('a', 'a'), rep('b', 'a')], 120)).toEqual({ kind: 'complete', winnerId: 'a' });
    expect(settle([rep('a', 'b')], 120)).toEqual({ kind: 'complete', winnerId: 'b' });
    expect(settle([rep('a', 'a')], 120)).toEqual({ kind: 'confirm', winnerId: 'a' });
    expect(settle([rep('a', 'a'), rep('b', 'b')], 120)).toEqual({ kind: 'dispute' });
    expect(settle([rep('a', 'a', { checksum: 'X' }), rep('b', 'a', { checksum: 'Y' })], 120)).toEqual({
      kind: 'dispute',
    });
    expect(settle([rep('a', 'a', { checksum: 'ab' }), rep('b', 'a', { checksum: 'AB' })], 120)).toEqual({
      kind: 'complete',
      winnerId: 'a',
    });
    expect(settle([rep('a', null, { endReason: 'desync' })], 120)).toEqual({
      kind: 'void',
      reason: 'desync',
    });
    expect(settle([rep('a', 'a', { durationS: 60 })], 120)).toEqual({ kind: 'void', reason: 'too_short' });
  });
});

describe('global game reports', () => {
  const sid = (n: number) => `765611980000000${String(n).padStart(2, '0')}`;
  const game = (over: Partial<GameReport> = {}): unknown => ({
    gameId: '0f8c7a2e-1111-4111-8111-111111111111',
    buildId: 1,
    durationS: 900,
    teams: [
      { team: 1, place: 1, players: [sid(1), sid(2)] },
      { team: 2, place: 2, players: [sid(3), sid(4)] },
    ],
    hasAi: false,
    gameplayMods: false,
    victory: 'standard',
    ...over,
  });
  it('parses and checks eligibility', () => {
    const g = parseGameReport(game()) as GameReport;
    expect(typeof g).toBe('object');
    expect(ineligibleReason(g)).toBeNull();
    expect(ineligibleReason(parseGameReport(game({ hasAi: true })) as GameReport)).toBe('ai');
    expect(ineligibleReason(parseGameReport(game({ durationS: 100 })) as GameReport)).toBe('too_short');
    expect(parseGameReport({ ...(game() as object), gameId: 'nope' })).toBe('gameId');
  });
  it('rates once two teams agree', () => {
    const g = parseGameReport(game()) as GameReport;
    expect(readyToRate(new Map([[sid(1), g]]))).toBe('wait');
    expect(
      readyToRate(
        new Map([
          [sid(1), g],
          [sid(2), g],
        ]),
      ),
    ).toBe('wait');
    expect(
      readyToRate(
        new Map([
          [sid(1), g],
          [sid(3), g],
        ]),
      ),
    ).toBe('rate');
    const flipped = parseGameReport(
      game({
        teams: [
          { team: 1, place: 2, players: [sid(1), sid(2)] },
          { team: 2, place: 1, players: [sid(3), sid(4)] },
        ],
      }),
    ) as GameReport;
    expect(
      readyToRate(
        new Map([
          [sid(1), g],
          [sid(3), flipped],
        ]),
      ),
    ).toBe('disputed');
  });
});

describe('seasons', () => {
  const day = 86_400_000;
  const iso = (ms: number) => new Date(ms).toISOString();
  const base = {
    resetStrength: 0.5,
    placementGames: 5,
    placementCap: 'Leviathan I',
    decayDays: 14,
    minBuild: null,
  };
  it('validates and refuses overlaps', () => {
    const ok = checkSeason({ ...base, name: 'Season 1', startsAt: iso(0), endsAt: iso(90 * day) }, [], null);
    expect('ok' in ok && ok.ok.placementCapStep).toBe(11);
    const clash = checkSeason(
      { ...base, name: 'Season 2', startsAt: iso(80 * day), endsAt: iso(170 * day) },
      [{ id: 1, name: 'Season 1', startsAt: iso(0), endsAt: iso(90 * day) }],
      null,
    );
    expect('problems' in clash && clash.problems).toEqual(['Overlaps Season 1.']);
    const bad = checkSeason(
      { ...base, name: '', startsAt: 'x', endsAt: iso(0), placementCap: 'Gold' },
      [],
      null,
    );
    expect('problems' in bad && bad.problems.length).toBeGreaterThanOrEqual(3);
  });
  it('knows the active, next and launched state', () => {
    const seasons = [
      { startsAt: iso(10 * day), endsAt: iso(20 * day) },
      { startsAt: iso(30 * day), endsAt: iso(40 * day) },
    ];
    expect(rankedLaunched(seasons, 5 * day)).toBe(false);
    expect(nextSeason(seasons, 5 * day)).toBe(seasons[0]);
    expect(activeSeason(seasons, 15 * day)).toBe(seasons[0]);
    expect(activeSeason(seasons, 25 * day)).toBeNull();
    expect(rankedLaunched(seasons, 25 * day)).toBe(true);
    expect(nextSeason(seasons, 25 * day)).toBe(seasons[1]);
  });
});
