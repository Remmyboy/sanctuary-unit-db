// Queue dodges: declining or missing the accept check, or backing out
// before the game starts. The first `freeDodges` in a rolling window cost
// nothing; after that each one locks the queue for the next step of
// `lockoutMinutes` (the last step repeats). The count resets once the
// player goes `dodgeResetH` hours without one.

import type { RankedSettings } from './settings';

export interface DodgeState {
  offenses: number;
  lastOffenseMs: number | null;
  lockedUntilMs: number | null;
}

type DodgeRules = Pick<RankedSettings, 'freeDodges' | 'lockoutMinutes' | 'dodgeResetH'>;

export function recordDodge(prev: DodgeState | null, nowMs: number, s: DodgeRules): DodgeState {
  const stale = prev?.lastOffenseMs == null || nowMs - prev.lastOffenseMs > s.dodgeResetH * 3_600_000;
  const offenses = (stale ? 0 : prev.offenses) + 1;
  const over = offenses - s.freeDodges;
  const minutes = over > 0 ? s.lockoutMinutes[Math.min(over, s.lockoutMinutes.length) - 1] : 0;
  return {
    offenses,
    lastOffenseMs: nowMs,
    lockedUntilMs: minutes > 0 ? nowMs + minutes * 60_000 : (prev?.lockedUntilMs ?? null),
  };
}

export const lockedUntil = (d: DodgeState | null, nowMs: number): number | null =>
  d?.lockedUntilMs && d.lockedUntilMs > nowMs ? d.lockedUntilMs : null;
