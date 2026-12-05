// The tournament lifecycle and signup rules (docs/tournaments-plan.md),
// as pure functions the server applies inside a transaction.
//
//   draft → signups → checkin (optional) → seeding → active → finished
//   cancelled from anywhere before finished

import type { PlayerId } from './types';

export type TournamentStatus =
  'draft' | 'signups' | 'checkin' | 'seeding' | 'active' | 'finished' | 'cancelled';

export type EntryStatus = 'registered' | 'waitlisted' | 'withdrawn' | 'dropped' | 'removed';

const NEXT: Record<TournamentStatus, readonly TournamentStatus[]> = {
  draft: ['signups', 'cancelled'],
  signups: ['checkin', 'seeding', 'draft', 'cancelled'],
  checkin: ['seeding', 'signups', 'cancelled'],
  // Back to signups reopens them (a late player, a mistake in the cap).
  seeding: ['active', 'signups', 'cancelled'],
  active: ['finished', 'cancelled'],
  finished: [],
  cancelled: [],
};

export const canMoveTo = (from: TournamentStatus, to: TournamentStatus): boolean => NEXT[from].includes(to);

// Only drafts can be deleted; anything that was ever public is cancelled.
export const canDelete = (status: TournamentStatus): boolean => status === 'draft';

// Players can sign up or withdraw themselves only while signups or check-in
// are open. Once seeding starts the director controls the list.
export const playersCanSignUp = (status: TournamentStatus): boolean =>
  status === 'signups' || status === 'checkin';

// New signups also stop at the director's signup cutoff, if they set one.
// Withdrawing and checking in still follow the status alone.
export const signupsOpen = (
  status: TournamentStatus,
  closesAt: Date | string | null,
  now: number = Date.now(),
): boolean => playersCanSignUp(status) && (closesAt === null || now < new Date(closesAt).getTime());

export const directorCanEditEntries = (status: TournamentStatus): boolean =>
  status === 'signups' || status === 'checkin' || status === 'seeding';

export interface Entry {
  player: PlayerId;
  status: EntryStatus;
  signedUpAt: number; // ms
  checkedIn: boolean;
}

const bySignup = (x: Entry, y: Entry): number =>
  x.signedUpAt - y.signedUpAt || (x.player < y.player ? -1 : 1);

// A new signup takes a place if there's room, otherwise joins the waitlist.
export function signupStatus(entries: readonly Entry[], cap: number | null): 'registered' | 'waitlisted' {
  const registered = entries.filter((e) => e.status === 'registered').length;
  return cap === null || registered < cap ? 'registered' : 'waitlisted';
}

// After someone leaves during signups: the earliest waitlisted players move
// up into any free places. Returns who to promote, in order.
export function promotions(entries: readonly Entry[], cap: number | null): PlayerId[] {
  const registered = entries.filter((e) => e.status === 'registered').length;
  const waiting = entries.filter((e) => e.status === 'waitlisted').sort(bySignup);
  const room = cap === null ? waiting.length : Math.max(0, cap - registered);
  return waiting.slice(0, room).map((e) => e.player);
}

export interface CheckinOutcome {
  dropped: PlayerId[]; // registered but didn't check in
  promoted: PlayerId[]; // waitlisted, checked in, and there was room
}

// When check-in closes: registered players who didn't check in are dropped,
// and the freed places go to checked-in waitlisted players in signup order.
// Waitlisted players who didn't check in stay on the waitlist.
export function closeCheckin(entries: readonly Entry[], cap: number | null): CheckinOutcome {
  const dropped = entries.filter((e) => e.status === 'registered' && !e.checkedIn).map((e) => e.player);
  const staying = entries.filter((e) => e.status === 'registered' && e.checkedIn).length;
  const candidates = entries.filter((e) => e.status === 'waitlisted' && e.checkedIn).sort(bySignup);
  const room = cap === null ? candidates.length : Math.max(0, cap - staying);
  return { dropped, promoted: candidates.slice(0, room).map((e) => e.player) };
}

export interface SeedCandidate {
  player: PlayerId;
  rating: number | null; // overall rating; null = unrated
  signedUpAt: number;
}

// The starting seed order: rated players by rating, unrated after them, ties
// by who signed up first. The director reorders from here.
export function defaultSeeding(players: readonly SeedCandidate[]): PlayerId[] {
  return [...players]
    .sort(
      (x, y) =>
        (x.rating === null ? 1 : 0) - (y.rating === null ? 1 : 0) ||
        (y.rating ?? 0) - (x.rating ?? 0) ||
        x.signedUpAt - y.signedUpAt,
    )
    .map((p) => p.player);
}

// Slugs for share links: lowercase words joined by hyphens.
export function slugify(title: string): string {
  return (
    title
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 50)
      .replace(/-+$/, '') || 'tournament'
  );
}

// Best-of must be odd so a series always has a winner.
export const isBestOf = (n: unknown): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 9 && n % 2 === 1;

// Games needed to win a best-of-n series.
export const winsNeeded = (bestOf: number): number => Math.floor(bestOf / 2) + 1;

// Checks a reported series: per-game winners, in order, for a best-of-n
// between a and b. Valid when one player reaches the wins needed with the
// last game and no game is played after the series is decided. Returns the
// series winner and score, or a reason it's invalid.
export function scoreSeries(
  bestOf: number,
  a: PlayerId,
  b: PlayerId,
  gameWinners: readonly PlayerId[],
): { winner: PlayerId; aGames: number; bGames: number } | { error: string } {
  const need = winsNeeded(bestOf);
  let aGames = 0;
  let bGames = 0;
  for (const [i, w] of gameWinners.entries()) {
    if (w !== a && w !== b) return { error: `Game ${i + 1}'s winner isn't in this match.` };
    if (aGames === need || bGames === need)
      return { error: 'Games were reported after the series was already won.' };
    if (w === a) aGames++;
    else bGames++;
  }
  if (aGames < need && bGames < need)
    return { error: `Someone needs ${need} game wins to take a best of ${bestOf}.` };
  return { winner: aGames > bGames ? a : b, aGames, bGames };
}
