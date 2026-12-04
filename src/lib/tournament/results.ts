// A finished tournament's final places, across its stages, and the words for
// them ("1st", "3rd–4th").

import type { Placement, PlayerId } from './types';

export interface StagePlaces {
  seeds: readonly PlayerId[]; // who played the stage
  placements: readonly Placement[]; // the stage's own places (stagePlacements)
}

// The last stage decides the top places; everyone who went out in an earlier
// stage comes after everyone who got further, in the order that stage left
// them. Ties carry over: players sharing a place in a stage share it here.
export function tournamentPlacements(stages: readonly StagePlaces[]): Placement[] {
  const out: Placement[] = [];
  const placed = new Set<PlayerId>();
  for (let i = stages.length - 1; i >= 0; i--) {
    const fresh = stages[i].placements.filter((p) => !placed.has(p.player));
    const offset = out.length;
    for (const p of fresh) {
      out.push({ player: p.player, place: offset + 1 + fresh.filter((q) => q.place < p.place).length });
    }
    for (const p of fresh) placed.add(p.player);
  }
  return out;
}

export function ordinal(n: number): string {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
  return `${n}${suffix}`;
}

// "1st", or "5th–8th" when `tied` players share the place.
export const placeLabel = (place: number, tied: number): string =>
  tied > 1 ? `${ordinal(place)}–${ordinal(place + tied - 1)}` : ordinal(place);

// Each player's label within a full placement list.
export function placeLabels(placements: readonly Placement[]): Map<PlayerId, string> {
  const counts = new Map<number, number>();
  for (const p of placements) counts.set(p.place, (counts.get(p.place) ?? 0) + 1);
  return new Map(placements.map((p) => [p.player, placeLabel(p.place, counts.get(p.place)!)]));
}
