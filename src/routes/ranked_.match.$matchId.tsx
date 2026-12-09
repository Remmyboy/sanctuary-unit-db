// One ranked v2 match: who played what, how it settled, the LP it moved,
// and the replay. Hidden before the cutover like the rest of ranked v2.

import { useEffect, useState } from 'react';
import { Link, createFileRoute } from '@tanstack/react-router';
import { RankBadge } from '../components/RankBadge';
import { NotOpen } from '../components/RankedShared';
import { rankedMatch } from '../server/ranked-fns';
import { parseRankLabel } from '../lib/ranked/tiers';
import type { SiteMatchView } from '../lib/ranked/types';

export const Route = createFileRoute('/ranked_/match/$matchId')({
  ssr: false,
  head: () => ({ meta: [{ title: 'Ranked match — SanctuaryDB' }] }),
  component: RankedMatchPage,
});

const PHASE_TEXT: Record<SiteMatchView['phase'], string> = {
  accept: 'Waiting for both players to accept',
  lobby: 'Host is creating the lobby',
  joining: 'Joining the lobby',
  launching: 'Launching',
  playing: 'In progress',
  reporting: 'Result reported, waiting for confirmation',
  completed: 'Completed',
  disputed: 'Disputed — an admin will rule on it',
  voided: 'Voided — no LP changed',
  cancelled: 'Cancelled before it started',
};

const REASON_TEXT: Record<string, string> = {
  accept_timeout: 'someone missed the accept check',
  declined: 'a player declined',
  lobby_timeout: 'the lobby was never created',
  join_timeout: 'the guest never joined',
  start_timeout: 'the game never started',
  failed: 'the game failed to launch',
  left: 'a player left before the start',
  too_short: 'it ended under two minutes in',
  desync: 'the game desynced',
  abandoned: 'no result was ever reported',
  admin: 'an admin voided it',
};

function RankedMatchPage() {
  const { matchId } = Route.useParams();
  const [m, setM] = useState<SiteMatchView | null | undefined>(undefined);

  useEffect(() => {
    rankedMatch({ data: { matchId } })
      .then(setM)
      .catch(() => setM(null));
  }, [matchId]);

  if (m === undefined) return <main className="profile" />;
  if (m === null) return <NotOpen />;

  return (
    <main className="profile ranked-match">
      <Link to="/ranked" className="linkish back">
        ← Ranked
      </Link>
      <header className="profile-head">
        <div>
          <h1>{m.mapName}</h1>
          <p className="dim">
            {m.seasonName} · {new Date(m.createdAt).toLocaleString()}
            {m.durationS !== null ? ` · ${Math.floor(m.durationS / 60)} min` : ''}
          </p>
        </div>
      </header>
      <p>
        <strong>{PHASE_TEXT[m.phase]}</strong>
        {m.reason && REASON_TEXT[m.reason] ? ` — ${REASON_TEXT[m.reason]}.` : ''}
        {m.settledBy === 'admin' && m.phase === 'completed' ? ' (settled by an admin)' : ''}
      </p>

      <div className="ranked-versus">
        {m.players.map((p) => {
          const after = p.rankAfter ? parseRankLabel(p.rankAfter) : null;
          return (
            <section key={p.steamId} className="ranked-side" data-outcome={p.outcome ?? undefined}>
              <div className="ranked-side-head">
                {p.avatarUrl && <img src={p.avatarUrl} alt="" width={40} height={40} />}
                <div>
                  <Link to="/ranked/player/$steamId" params={{ steamId: p.steamId }}>
                    <strong>{p.name}</strong>
                  </Link>
                  <div className="dim">
                    {p.faction} · slot {p.slot}
                    {p.isHost ? ' · host' : ''}
                  </div>
                </div>
                {p.outcome && (
                  <span className="ranked-outcome">{p.outcome === 'win' ? 'Victory' : 'Defeat'}</span>
                )}
              </div>
              {p.outcome && (
                <div className="ranked-rank">
                  <RankBadge tier={after?.tier ?? null} division={after?.division ?? null} size={40} />
                  <div>
                    {p.placementNo !== null ? (
                      <>
                        <div>Placement game {p.placementNo}</div>
                        {p.placedAt && <div className="dim">Placed at {p.placedAt}</div>}
                      </>
                    ) : (
                      <>
                        <div>
                          {p.rankAfter} · {p.lpAfter} LP{' '}
                          <span className="dim">
                            ({p.lpDelta !== null && p.lpDelta > 0 ? '+' : ''}
                            {p.lpDelta})
                          </span>
                        </div>
                        <div className="dim">
                          from {p.rankBefore} · {p.lpBefore} LP
                          {p.promoted ? ' · promoted' : ''}
                          {p.demoted ? ' · demoted' : ''}
                        </div>
                      </>
                    )}
                  </div>
                </div>
              )}
            </section>
          );
        })}
      </div>

      {m.replay?.status === 'ready' && (
        <a className="btn replay-dl" href={`/api/v2/ranked/replays/${m.id}`} download={m.replay.fileName}>
          Download replay ({(m.replay.sizeBytes / 1_048_576).toFixed(1)} MB)
        </a>
      )}
      {m.replay?.status === 'expired' && (
        <p className="dim">The replay has expired: it was recorded on a game build that is long gone.</p>
      )}
    </main>
  );
}
