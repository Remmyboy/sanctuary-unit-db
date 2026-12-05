// Words for the tournament pages: statuses, formats, rounds, and the
// datetime-local ↔ ISO conversions the forms need.

import type { EntryStatus, TournamentStatus } from './lifecycle';
import type { StageFormat } from './stage';

export const STATUS_LABEL: Record<TournamentStatus, string> = {
  draft: 'Draft',
  signups: 'Signups open',
  checkin: 'Check-in open',
  seeding: 'Seeding',
  active: 'In progress',
  finished: 'Finished',
  cancelled: 'Cancelled',
};

// The status chip: "Signups open" turns to "Signups closed" once the cutoff
// passes, while the director has yet to move the tournament on.
export const statusLabel = (t: { status: TournamentStatus; signupsCloseAt: string | null }): string =>
  t.status === 'signups' && t.signupsCloseAt !== null && isPast(t.signupsCloseAt)
    ? 'Signups closed'
    : STATUS_LABEL[t.status];

export const ENTRY_LABEL: Record<EntryStatus, string> = {
  registered: 'In',
  waitlisted: 'Waitlist',
  withdrawn: 'Withdrew',
  dropped: 'Missed check-in',
  removed: 'Removed',
};

export const FORMAT_LABEL: Record<StageFormat, string> = {
  single: 'Single elimination',
  double: 'Double elimination',
  round_robin: 'Round robin',
  swiss: 'Swiss',
};

// "Upper round 2", "Lower final", "Grand final reset"… `rounds` is how many
// rounds that side has, so the last can be called a final.
export function roundLabel(format: StageFormat, side: string, round: number, rounds: number): string {
  if (side === 'third-place') return '3rd-place match';
  if (side === 'grand-final') return round === 1 ? 'Grand final' : 'Grand final reset';
  const last = round === rounds;
  if (format === 'single') {
    if (last) return 'Final';
    if (round === rounds - 1) return 'Semi-finals';
    if (round === rounds - 2) return 'Quarter-finals';
    return `Round ${round}`;
  }
  if (side === 'winners') return last ? 'Upper final' : `Upper round ${round}`;
  if (side === 'losers') return last ? 'Lower final' : `Lower round ${round}`;
  return `Round ${round}`;
}

const pad = (n: number) => String(n).padStart(2, '0');

// ISO → the value a <input type="datetime-local"> shows, in the viewer's zone.
export function toLocalInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// A datetime-local value (the viewer's zone) → ISO, or null when empty.
export function fromLocalInput(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export const formatWhen = (iso: string | null): string =>
  iso
    ? new Date(iso).toLocaleString(undefined, {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      })
    : 'Not set';

export const formatBytes = (n: number): string =>
  n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;

// A time as someone in `timeZone` sees it ("Sat 14 Dec, 20:00").
export const formatIn = (iso: string, timeZone: string): string => {
  try {
    return new Date(iso).toLocaleString(undefined, {
      timeZone,
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return formatWhen(iso);
  }
};

// "in 3h 20m", "in 2d 4h", "in 2 days", "5h ago", "just now". Two units at
// most, and a zero second unit is dropped.
export function fromNow(iso: string, now = Date.now()): string {
  const ms = new Date(iso).getTime() - now;
  const mins = Math.round(Math.abs(ms) / 60_000);
  if (mins < 1) return 'just now';
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  const span =
    d > 0
      ? h > 0 && d < 3
        ? `${d}d ${h}h`
        : `${d} day${d === 1 ? '' : 's'}`
      : h > 0
        ? m > 0
          ? `${h}h ${m}m`
          : `${h}h`
        : `${m}m`;
  return ms >= 0 ? `in ${span}` : `${span} ago`;
}

export const MATCH_STATE_LABEL: Record<string, string> = {
  pending: 'Waiting on an earlier match',
  ready: 'To be played',
  reported: 'Result reported',
  disputed: 'Disputed',
  final: 'Final',
  bye: 'Bye',
  void: 'Not played',
  skipped: 'Not needed',
  forfeit: 'Forfeit',
};

export const isPast = (iso: string): boolean => new Date(iso).getTime() < Date.now();
