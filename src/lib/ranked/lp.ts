// How visible ranks move: placement from MMR, LP per game, promotion,
// demotion, tier protection, the Titan drop-out and Titan decay. Pure, so the
// rules are unit tested here and the server only stores what these return.

import { APEX, LADDER_STEPS, divisionStep, rankAtStep, rankPosition, tierIndex, type Rank } from './tiers';
import type { RankedSettings } from './settings';

type MmrRules = Pick<RankedSettings, 'mmrBase' | 'mmrPerDivision'>;

// The MMR a rank "should" have: where it sits on the ladder in MMR terms.
export const rankMmr = (r: Rank, s: MmrRules): number => s.mmrBase + rankPosition(r) * s.mmrPerDivision;

// Where an MMR lands on the ladder, at most `capStep` (the division step a
// placement may reach, e.g. 11 = Leviathan I). LP is the way through the division.
export function rankFromMmr(mmr: number, s: MmrRules, capStep: number = LADDER_STEPS): Rank {
  const pos = Math.max(0, (mmr - s.mmrBase) / s.mmrPerDivision);
  const cap = Math.min(capStep, LADDER_STEPS);
  if (pos >= cap) {
    const at = rankAtStep(cap);
    // Capped below Titan: the top of the cap division, but at 0 LP so the
    // first win is a real step. Titan keeps the excess as LP.
    const lp = at.tier === APEX ? Math.round((pos - LADDER_STEPS) * 100) : 0;
    return { ...at, lp };
  }
  const at = rankAtStep(pos);
  return { ...at, lp: Math.min(99, Math.round((pos - Math.floor(pos)) * 100)) };
}

type LpRules = Pick<
  RankedSettings,
  'mmrBase' | 'mmrPerDivision' | 'lpBase' | 'lpSpread' | 'lpPerDivisionGap'
>;

// LP for one game. A player whose MMR is ahead of their rank wins more and
// loses less, so they climb to where they belong; one behind does the reverse.
export function lpChange(won: boolean, mmr: number, rank: Rank, s: LpRules): number {
  const gap = (mmr - rankMmr(rank, s)) / s.mmrPerDivision; // in divisions
  const adj = Math.max(-s.lpSpread, Math.min(s.lpSpread, gap * s.lpPerDivisionGap));
  return won ? Math.max(1, Math.round(s.lpBase + adj)) : -Math.max(1, Math.round(s.lpBase - adj));
}

export interface LpOutcome {
  rank: Rank;
  protectedGames: number;
  promoted: boolean;
  demoted: boolean;
}

type ApplyRules = Pick<RankedSettings, 'demoteLp' | 'protectedGames'>;

// Applies one game's LP. `protectedGames` is how many games the player has
// left of new-tier protection, and comes back reduced by this game.
export function applyLp(rank: Rank, delta: number, protectedGames: number, s: ApplyRules): LpOutcome {
  const protLeft = Math.max(0, protectedGames - 1);

  if (delta >= 0) {
    let step = divisionStep(rank);
    let lp = rank.lp + delta;
    let promoted = false;
    let prot = protLeft;
    while (step < LADDER_STEPS && lp >= 100) {
      const from = rankAtStep(step);
      step += 1;
      lp -= 100;
      promoted = true;
      const to = rankAtStep(step);
      if (to.tier !== from.tier) prot = s.protectedGames;
    }
    return { rank: { ...rankAtStep(step), lp }, protectedGames: prot, promoted, demoted: false };
  }

  if (rank.tier === APEX) {
    const lp = rank.lp + delta;
    if (lp >= 0) return { rank: { ...rank, lp }, protectedGames: protLeft, promoted: false, demoted: false };
    return {
      rank: { ...rankAtStep(LADDER_STEPS - 1), lp: s.demoteLp },
      protectedGames: 0,
      promoted: false,
      demoted: true,
    };
  }

  // LP never goes below 0 inside a division; only a loss *at* 0 demotes.
  if (rank.lp > 0) {
    return {
      rank: { ...rank, lp: Math.max(0, rank.lp + delta) },
      protectedGames: protLeft,
      promoted: false,
      demoted: false,
    };
  }
  const step = divisionStep(rank);
  if (step === 0) return { rank, protectedGames: protLeft, promoted: false, demoted: false };
  const below = rankAtStep(step - 1);
  const crossesTier = tierIndex(below.tier) !== tierIndex(rank.tier);
  if (crossesTier && protectedGames > 0) {
    return { rank, protectedGames: protLeft, promoted: false, demoted: false };
  }
  return { rank: { ...below, lp: s.demoteLp }, protectedGames: protLeft, promoted: false, demoted: true };
}

// Titan decay: once a Titan player has been idle `decayDays`, they lose
// `perDay` LP for every further full day, down to 0 LP. It never takes them
// out of Titan. `sinceMs` is when decay was last applied (or the last game,
// whichever is later), so applying it twice never double-counts.
export function titanDecay(
  rank: Rank,
  lastPlayedMs: number,
  decayAppliedMs: number | null,
  nowMs: number,
  decayDays: number,
  perDay: number,
): { lp: number; appliedThroughMs: number } | null {
  if (rank.tier !== APEX || perDay <= 0) return null;
  const DAY = 86_400_000;
  const start = lastPlayedMs + decayDays * DAY;
  const from = Math.max(start, decayAppliedMs ?? 0);
  const days = Math.floor((nowMs - from) / DAY);
  if (days < 1) return null;
  return { lp: Math.max(0, rank.lp - days * perDay), appliedThroughMs: from + days * DAY };
}
