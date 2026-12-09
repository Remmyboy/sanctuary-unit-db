// Bits the ranked v2 pages share: the countdown text, the hidden-page
// answer, and the admin's preview banner before the cutover.

import { Link } from '@tanstack/react-router';
import type { RankedStatusView } from '../lib/ranked/types';

export function countdown(toMs: number, nowMs: number): string {
  const s = Math.max(0, Math.round((toMs - nowMs) / 1000));
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m ${s % 60}s`;
}

export function NotOpen() {
  return (
    <main className="profile">
      <p className="empty">Nothing here yet.</p>
    </main>
  );
}

export function PreviewBanner({ status }: { status: RankedStatusView | null }) {
  if (!status || status.launched) return null;
  return (
    <p className="ranked-preview">
      Admin preview — ranked is hidden from everyone else until the first season starts
      {status.nextSeason
        ? ` (${new Date(status.nextSeason.startsAt).toLocaleString()})`
        : ', and no season is scheduled yet'}
      . <Link to="/ranked/admin">Admin</Link>
    </p>
  );
}
