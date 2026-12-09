// Seasons: defined on the admin page, never hard-coded. Ranked is "open"
// while a season runs; the very first season's start is the cutover from
// the legacy ladder (before it, every ranked v2 surface is hidden from
// everyone but admins).

import { LADDER_STEPS, parseRankLabel, divisionStep, rankAtStep, rankLabel } from './tiers';

export interface Season {
  id: number;
  name: string;
  startsAt: string; // ISO
  endsAt: string; // ISO
  resetStrength: number; // 0..1, how far MMR is pulled back to the mean
  placementGames: number;
  placementCapStep: number; // highest division step a placement may reach
  decayDays: number; // Titan inactivity before decay starts
  minBuild: number | null;
}

export interface SeasonInput {
  name: string;
  startsAt: string;
  endsAt: string;
  resetStrength: number;
  placementGames: number;
  placementCap: string; // rank label, e.g. "Leviathan I"
  decayDays: number;
  minBuild: number | null;
}

export const DEFAULT_SEASON: Omit<SeasonInput, 'name' | 'startsAt' | 'endsAt'> = {
  resetStrength: 0.5,
  placementGames: 5,
  placementCap: 'Leviathan I',
  decayDays: 14,
  minBuild: null,
};

export const placementCapLabel = (step: number): string => rankLabel(rankAtStep(step));

export type SeasonPhase = 'upcoming' | 'active' | 'ended';

export function seasonPhase(s: Pick<Season, 'startsAt' | 'endsAt'>, nowMs: number): SeasonPhase {
  if (nowMs < Date.parse(s.startsAt)) return 'upcoming';
  if (nowMs < Date.parse(s.endsAt)) return 'active';
  return 'ended';
}

export const activeSeason = <S extends Pick<Season, 'startsAt' | 'endsAt'>>(seasons: S[], nowMs: number) =>
  seasons.find((s) => seasonPhase(s, nowMs) === 'active') ?? null;

export const nextSeason = <S extends Pick<Season, 'startsAt' | 'endsAt'>>(seasons: S[], nowMs: number) =>
  seasons
    .filter((s) => seasonPhase(s, nowMs) === 'upcoming')
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))[0] ?? null;

// Ranked v2 has launched once any season has started: the cutover.
export const rankedLaunched = (seasons: Pick<Season, 'startsAt'>[], nowMs: number): boolean =>
  seasons.some((s) => Date.parse(s.startsAt) <= nowMs);

const overlaps = (a: { startsAt: string; endsAt: string }, b: { startsAt: string; endsAt: string }) =>
  Date.parse(a.startsAt) < Date.parse(b.endsAt) && Date.parse(b.startsAt) < Date.parse(a.endsAt);

// Validates an admin's season against the others. Returns the cleaned
// season row values, or the list of problems.
export function checkSeason(
  input: unknown,
  others: Pick<Season, 'id' | 'name' | 'startsAt' | 'endsAt'>[],
  selfId: number | null,
): { ok: Omit<Season, 'id'> } | { problems: string[] } {
  const d = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const problems: string[] = [];
  const name = typeof d.name === 'string' ? d.name.trim() : '';
  if (name.length < 1 || name.length > 60) problems.push('Name is required (up to 60 characters).');
  const startsAt = typeof d.startsAt === 'string' ? Date.parse(d.startsAt) : NaN;
  const endsAt = typeof d.endsAt === 'string' ? Date.parse(d.endsAt) : NaN;
  if (!Number.isFinite(startsAt)) problems.push('Start time is required.');
  if (!Number.isFinite(endsAt)) problems.push('End time is required.');
  if (Number.isFinite(startsAt) && Number.isFinite(endsAt) && endsAt - startsAt < 86_400_000) {
    problems.push('A season must last at least a day.');
  }
  const num = (k: string, lo: number, hi: number, label: string): number => {
    const v = d[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) {
      problems.push(`${label} must be ${lo}–${hi}.`);
      return lo;
    }
    return v;
  };
  const resetStrength = num('resetStrength', 0, 1, 'Reset strength');
  const placementGames = Math.round(num('placementGames', 0, 20, 'Placement games'));
  const decayDays = Math.round(num('decayDays', 1, 365, 'Decay days'));
  const cap = typeof d.placementCap === 'string' ? parseRankLabel(d.placementCap) : null;
  if (!cap) problems.push('Placement cap must be a rank, e.g. "Leviathan I" or "Titan".');
  let minBuild: number | null = null;
  if (d.minBuild !== null && d.minBuild !== undefined && d.minBuild !== '') {
    if (typeof d.minBuild !== 'number' || !Number.isInteger(d.minBuild) || d.minBuild < 1) {
      problems.push('Minimum build must be a positive whole number, or empty.');
    } else minBuild = d.minBuild;
  }

  if (problems.length === 0) {
    const self = { startsAt: new Date(startsAt).toISOString(), endsAt: new Date(endsAt).toISOString() };
    for (const o of others) {
      if (o.id !== selfId && overlaps(self, o)) problems.push(`Overlaps ${o.name}.`);
    }
  }
  if (problems.length > 0) return { problems };
  return {
    ok: {
      name,
      startsAt: new Date(startsAt).toISOString(),
      endsAt: new Date(endsAt).toISOString(),
      resetStrength,
      placementGames,
      placementCapStep: Math.min(LADDER_STEPS, divisionStep(cap!)),
      decayDays,
      minBuild,
    },
  };
}
