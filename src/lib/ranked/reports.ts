// Settling a ranked match from the players' end-of-game reports
// (docs/ranked-v2-game-spec.md, "How reports settle"). Pure: the server
// calls it after every report and when a confirm window runs out.

export const END_REASONS = ['commander_killed', 'surrender', 'disconnect', 'desync', 'other'] as const;
export type EndReason = (typeof END_REASONS)[number];
export const isEndReason = (v: unknown): v is EndReason =>
  typeof v === 'string' && (END_REASONS as readonly string[]).includes(v);

export interface MatchReport {
  playerId: string;
  winnerId: string | null;
  durationS: number;
  endReason: EndReason;
  checksum: string | null;
}

export type Settlement =
  | { kind: 'wait' } // no report yet
  | { kind: 'complete'; winnerId: string }
  | { kind: 'confirm'; winnerId: string } // one self-claimed win: completes when the window runs out
  | { kind: 'dispute' }
  | { kind: 'void'; reason: 'desync' | 'too_short' };

export function settle(reports: MatchReport[], voidUnderS: number): Settlement {
  if (reports.length === 0) return { kind: 'wait' };
  if (reports.some((r) => r.endReason === 'desync' || r.winnerId === null))
    return { kind: 'void', reason: 'desync' };
  if (Math.max(...reports.map((r) => r.durationS)) < voidUnderS) return { kind: 'void', reason: 'too_short' };
  // The checksum is the host's state hash at the tick the winner was decided,
  // so both honest clients send the same one. Different checksums mean the
  // reports aren't about the same game or tick, or one was altered: an admin
  // looks, rather than a void a loser could trigger with a made-up hash.
  const sums = reports.map((r) => r.checksum).filter((c): c is string => !!c);
  if (sums.length >= 2 && new Set(sums.map((c) => c.toLowerCase())).size > 1) return { kind: 'dispute' };

  const winners = new Set(reports.map((r) => r.winnerId));
  if (winners.size > 1) return { kind: 'dispute' };
  const winnerId = reports[0].winnerId as string;
  if (reports.length >= 2) return { kind: 'complete', winnerId };
  // One report: a concession applies at once; a claimed win waits.
  return reports[0].playerId === winnerId ? { kind: 'confirm', winnerId } : { kind: 'complete', winnerId };
}
