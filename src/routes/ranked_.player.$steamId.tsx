// A player's ranked v2 profile: rank this season, the climb, past seasons,
// the global rating and recent matches. Hidden before the cutover like the
// rest of ranked v2.

import { useEffect, useState } from 'react';
import { Link, createFileRoute } from '@tanstack/react-router';
import { LpGraph } from '../components/LpGraph';
import { RankBadge } from '../components/RankBadge';
import { NotOpen } from '../components/RankedShared';
import { rankedProfile } from '../server/ranked-fns';
import type { RankedProfileView } from '../lib/ranked/types';

export const Route = createFileRoute('/ranked_/player/$steamId')({
  ssr: false,
  head: () => ({ meta: [{ title: 'Ranked profile — SanctuaryDB' }] }),
  component: RankedProfilePage,
});

const minutes = (s: number | null) =>
  s === null ? '—' : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

function RankedProfilePage() {
  const { steamId } = Route.useParams();
  const [p, setP] = useState<RankedProfileView | null | undefined>(undefined);

  useEffect(() => {
    rankedProfile({ data: { steamId } })
      .then(setP)
      .catch(() => setP(null));
  }, [steamId]);

  if (p === undefined) return <main className="profile" />;
  if (p === null) return <NotOpen />;

  const r = p.rank;
  return (
    <main className="profile ranked-profile">
      <Link to="/ranked" className="linkish back">
        ← Ranked
      </Link>
      <header className="profile-head">
        {p.avatarUrl && <img src={p.avatarUrl} alt="" width={64} height={64} />}
        <div>
          <h1>{p.name}</h1>
          <p className="dim">
            <Link to="/ladder/player/$steamId" params={{ steamId }}>
              Legacy ladder profile
            </Link>
          </p>
        </div>
      </header>

      <div className="rating-chips">
        <div className="rating-chip ranked-chip">
          <div className="rk">{p.season?.name ?? 'Ranked'}</div>
          {r?.placed ? (
            <div className="ranked-rank big">
              <RankBadge tier={r.tier} division={r.division} size={56} />
              <div>
                <div className="lb-rating">{r.label}</div>
                <div className="dim">
                  {r.lp} LP · #{r.position} · {r.wins}–{r.losses}
                  {r.protectedGames > 0 ? ` · ${r.protectedGames} protected` : ''}
                </div>
              </div>
            </div>
          ) : r ? (
            <div className="ranked-rank big">
              <RankBadge tier={null} division={null} size={56} />
              <div>
                <div className="lb-rating">Placing</div>
                <div className="dim">{r.placementsLeft} placement games left</div>
              </div>
            </div>
          ) : (
            <div className="dim">No games this season</div>
          )}
        </div>
        {p.global && (
          <div
            className="rating-chip"
            title="Across every eligible multiplayer game; used to balance custom lobbies."
          >
            <div className="rk">Global rating</div>
            <div className="lb-rating">{p.global.rating}</div>
            <div className="dim">
              {p.global.games} games{p.global.provisional ? ' · provisional' : ''}
            </div>
          </div>
        )}
      </div>

      {p.lpHistory.length > 1 && <LpGraph points={p.lpHistory} />}

      {p.history.length > 0 && (
        <section>
          <h2>Seasons</h2>
          <table className="lb-table">
            <thead>
              <tr>
                <th>Season</th>
                <th>Final</th>
                <th>Peak</th>
                <th className="num">W–L</th>
              </tr>
            </thead>
            <tbody>
              {p.history.map((h) => (
                <tr key={h.seasonId}>
                  <td>{h.seasonName}</td>
                  <td>
                    {h.final ? (
                      <span className="ranked-rank">
                        <RankBadge tier={h.final.tier} division={null} size={22} /> {h.final.label} ·{' '}
                        {h.final.lp} LP
                      </span>
                    ) : (
                      <span className="dim">unplaced</span>
                    )}
                  </td>
                  <td>{h.peak ? `${h.peak.label} · ${h.peak.lp} LP` : '—'}</td>
                  <td className="num">
                    {h.wins}–{h.losses}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section>
        <h2>Matches</h2>
        {p.matches.length === 0 ? (
          <p className="empty">No ranked matches yet.</p>
        ) : (
          <table className="lb-table history">
            <thead>
              <tr>
                <th>When</th>
                <th>Result</th>
                <th>Opponent</th>
                <th>Map</th>
                <th className="num">Length</th>
                <th className="num">LP</th>
                <th>Rank after</th>
              </tr>
            </thead>
            <tbody>
              {p.matches.map((m) => (
                <tr key={m.matchId} className="row-link">
                  <td>
                    <Link to="/ranked/match/$matchId" params={{ matchId: m.matchId }}>
                      {new Date(m.at).toLocaleDateString()}
                    </Link>
                  </td>
                  <td data-outcome={m.won === null ? undefined : m.won ? 'win' : 'loss'}>
                    {m.phase === 'completed' ? (m.won ? 'Win' : 'Loss') : m.phase}
                  </td>
                  <td>
                    {m.faction} vs{' '}
                    <Link to="/ranked/player/$steamId" params={{ steamId: m.opponent.steamId }}>
                      {m.opponent.name}
                    </Link>{' '}
                    <span className="dim">({m.opponent.faction})</span>
                  </td>
                  <td>{m.mapName}</td>
                  <td className="num">{minutes(m.durationS)}</td>
                  <td className="num">
                    {m.lpDelta === null ? '—' : m.lpDelta > 0 ? `+${m.lpDelta}` : m.lpDelta}
                  </td>
                  <td>
                    {m.rankAfter ?? '—'}
                    {m.hasReplay ? ' · ▶' : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </main>
  );
}
