// Ranked v2 tiers: six tiers of three divisions each, named for units from
// across the three factions in tech order, then the apex tier, Titan.
// Client-safe: the pages, the API and the rating code all read this.
//
// A rank is a position on one number line, `step`: 0 is Hedgehog III at 0
// LP, every division is one step, and Titan starts at step 18 (and its LP keeps
// counting). The MMR↔rank mapping and the LP rules work on that line.

export const TIERS = [
  { id: 'hedgehog', name: 'Hedgehog', unitId: 'ues1001', faction: 'EDA' },
  { id: 'gimlet', name: 'Gimlet', unitId: 'ugl1001', faction: 'Guard' },
  { id: 'paladin', name: 'Paladin', unitId: 'ucl2806', faction: 'Chosen' },
  { id: 'leviathan', name: 'Leviathan', unitId: 'uen3304', faction: 'EDA' },
  { id: 'quasar', name: 'Quasar', unitId: 'ugl4011', faction: 'Guard' },
  { id: 'babel', name: 'Babel', unitId: 'ucs4102', faction: 'Chosen' },
  { id: 'titan', name: 'Titan', unitId: null, faction: null },
] as const;

export type TierId = (typeof TIERS)[number]['id'];
export const APEX: TierId = 'titan';
export const DIVISIONS = 3; // III, II, I
export const LADDER_STEPS = (TIERS.length - 1) * DIVISIONS; // 18: where Titan starts

export const isTierId = (v: unknown): v is TierId => typeof v === 'string' && TIERS.some((t) => t.id === v);

export const tierIndex = (tier: TierId): number => TIERS.findIndex((t) => t.id === tier);
export const tierName = (tier: TierId): string => TIERS[tierIndex(tier)].name;

// A placed rank. `division` is 3, 2 or 1 below Titan and null in it.
export interface Rank {
  tier: TierId;
  division: number | null;
  lp: number;
}

const ROMAN = ['', 'I', 'II', 'III'];

export function rankLabel(r: Pick<Rank, 'tier' | 'division'>): string {
  return r.tier === APEX || r.division === null
    ? tierName(r.tier)
    : `${tierName(r.tier)} ${ROMAN[r.division]}`;
}

// The division's step on the ladder: Hedgehog III = 0 … Babel I = 17, Titan = 18.
export function divisionStep(r: Pick<Rank, 'tier' | 'division'>): number {
  const i = tierIndex(r.tier);
  if (r.tier === APEX) return LADDER_STEPS;
  return i * DIVISIONS + (DIVISIONS - (r.division ?? DIVISIONS));
}

// The division at a step (clamped to the ladder; anything ≥ 18 is Titan).
export function rankAtStep(step: number): Pick<Rank, 'tier' | 'division'> {
  const s = Math.max(0, Math.floor(step));
  if (s >= LADDER_STEPS) return { tier: APEX, division: null };
  const i = Math.floor(s / DIVISIONS);
  return { tier: TIERS[i].id, division: DIVISIONS - (s % DIVISIONS) };
}

// A rank's position as a continuous number: its division's step plus LP/100.
// In Titan, LP keeps counting past 100, so the position keeps rising.
export const rankPosition = (r: Rank): number => divisionStep(r) + r.lp / 100;

// Sort key for leaderboards: higher is better.
export const rankSortKey = (r: Rank): number => rankPosition(r);

export function parseRankLabel(label: string): Pick<Rank, 'tier' | 'division'> | null {
  const m = /^\s*(\w+)(?:\s+(I{1,3}))?\s*$/i.exec(label);
  if (!m) return null;
  const tier = TIERS.find((t) => t.name.toLowerCase() === m[1].toLowerCase());
  if (!tier) return null;
  if (tier.id === APEX) return m[2] ? null : { tier: APEX, division: null };
  if (!m[2]) return null;
  return { tier: tier.id, division: m[2].length };
}
