// The ranked 1v1 matchmaker. Everyone waiting is a candidate; each has a
// search range that starts at `searchStart` MMR either side and widens with
// time waited. Two players pair when they are on the same game build and
// each is inside the other's range. Longest-waiting players pick first,
// taking the closest MMR available.

import type { RankedSettings } from './settings';

export interface PairCandidate {
  playerId: string;
  mmr: number;
  buildId: number;
  joinedMs: number;
}

type PairRules = Pick<RankedSettings, 'searchStart' | 'searchGrowthPerMin' | 'searchMax'>;

export const searchRange = (joinedMs: number, nowMs: number, s: PairRules): number =>
  Math.min(s.searchMax, s.searchStart + (Math.max(0, nowMs - joinedMs) / 60_000) * s.searchGrowthPerMin);

export function pairPlayers(candidates: PairCandidate[], nowMs: number, s: PairRules): [string, string][] {
  const waiting = [...candidates].sort(
    (a, b) => a.joinedMs - b.joinedMs || a.playerId.localeCompare(b.playerId),
  );
  const taken = new Set<string>();
  const pairs: [string, string][] = [];
  for (const a of waiting) {
    if (taken.has(a.playerId)) continue;
    const rangeA = searchRange(a.joinedMs, nowMs, s);
    let best: PairCandidate | null = null;
    for (const b of waiting) {
      if (b === a || taken.has(b.playerId) || b.buildId !== a.buildId) continue;
      const diff = Math.abs(a.mmr - b.mmr);
      if (diff > rangeA || diff > searchRange(b.joinedMs, nowMs, s)) continue;
      if (!best || diff < Math.abs(a.mmr - best.mmr)) best = b;
    }
    if (best) {
      taken.add(a.playerId);
      taken.add(best.playerId);
      pairs.push([a.playerId, best.playerId]);
    }
  }
  return pairs;
}
