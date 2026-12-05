// Every finished ranked game, newest first, spoiler-free: who played, where
// and when, and the replay to download, but never who won. Opening a game
// shows it the same way, with the result and stats behind a reveal
// (replays_.$matchId.tsx). Public; degrades to its empty state when the
// backend is unreachable, like the ladder. The Tournaments tab lists decided
// tournament matches with their replays, game by game, also without the
// result (the match page has it).

import { useEffect, useState } from 'react';
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router';
import { PageHead } from '../components/PageHead';
import { formatBytes, formatPlayed } from '../lib/match-replay';
import { replayList } from '../server/replay-fns';
import { tournamentReplayList } from '../server/tournament-fns';
import type { ReplayListRow } from '../lib/ladder-types';
import type { TournamentReplayRow } from '../lib/tournament/views';

interface ReplaysSearch {
  only?: string; // 'replays': games with a replay to download; 'tournaments': tournament matches
}

export const Route = createFileRoute('/replays')({
  ssr: false,
  validateSearch: (raw: Record<string, unknown>): ReplaysSearch => ({
    only: raw.only === 'replays' || raw.only === 'tournaments' ? raw.only : undefined,
  }),
  head: () => ({
    meta: [
      { title: 'Replays — SanctuaryDB' },
      {
        name: 'description',
        content:
          'Replays of ranked Sanctuary: Shattered Sun games, spoiler-free: download a game and watch it before you see who won.',
      },
    ],
  }),
  component: ReplaysPage,
});

function ReplaysPage() {
  const { only } = Route.useSearch();
  const withReplay = only === 'replays';
  const tournaments = only === 'tournaments';

  return (
    <>
      <PageHead art="replays" eyebrow="Multiplayer" title="Replays">
        Every ranked game, without spoilers. See who played and where, download the replay, and open a game to
        reveal the result and stats when you're ready.
      </PageHead>
      <div className="toolbar">
        <div className="chips" role="group" aria-label="Show">
          <Link to="/replays" search={{}} className="chip" aria-pressed={!withReplay && !tournaments}>
            All games
          </Link>
          <Link to="/replays" search={{ only: 'replays' }} className="chip" aria-pressed={withReplay}>
            With a replay
          </Link>
          <Link to="/replays" search={{ only: 'tournaments' }} className="chip" aria-pressed={tournaments}>
            Tournaments
          </Link>
        </div>
      </div>
      {/* Keyed: a new filter is a new list, from page one. */}
      {tournaments ? <TournamentReplays /> : <ReplayList key={String(withReplay)} withReplay={withReplay} />}
    </>
  );
}

function ReplayList({ withReplay }: { withReplay: boolean }) {
  const navigate = useNavigate();
  const [rows, setRows] = useState<ReplayListRow[] | null | undefined>(undefined);
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let alive = true;
    replayList({ data: { page: 0, withReplay } })
      .then((r) => {
        if (!alive) return;
        setRows(r.rows);
        setHasMore(r.hasMore);
      })
      .catch(() => alive && setRows(null));
    return () => {
      alive = false;
    };
  }, [withReplay]);

  const more = () => {
    setLoading(true);
    replayList({ data: { page: page + 1, withReplay } })
      .then((r) => {
        setRows((prev) => [...(prev ?? []), ...r.rows]);
        setHasMore(r.hasMore);
        setPage(page + 1);
      })
      .catch(() => setHasMore(false))
      .finally(() => setLoading(false));
  };

  const open = (matchId: string) => void navigate({ to: '/replays/$matchId', params: { matchId } });

  return (
    <main className="replays">
      {rows === undefined ? null : rows === null ? (
        <p className="empty">Replays aren't reachable right now — they'll be back shortly.</p>
      ) : rows.length === 0 ? (
        <p className="empty">
          {withReplay
            ? 'No replays uploaded yet. Players can switch uploads on in LadderReporter.'
            : 'No ranked games played yet.'}
        </p>
      ) : (
        <>
          <table className="lb-table replay-table">
            <thead>
              <tr>
                <th>Players</th>
                <th>Map</th>
                <th>Mode</th>
                <th>Played</th>
                <th>Replay</th>
                <th aria-label="View" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr
                  key={r.matchId}
                  className="row-link"
                  // The whole row opens the game; the links and the
                  // download inside it keep their own clicks.
                  onClick={(e) => {
                    if (!(e.target as HTMLElement).closest('a, button')) open(r.matchId);
                  }}
                >
                  <td className="replay-players">
                    {r.teams.map((team, i) => (
                      <span key={i}>
                        {i > 0 && <span className="vs"> vs </span>}
                        {team.map((p, j) => (
                          <span key={p.steamId}>
                            {j > 0 && ', '}
                            {p.personaName}
                          </span>
                        ))}
                      </span>
                    ))}
                  </td>
                  <td className="replay-map" title={r.mapName}>
                    {r.mapName}
                  </td>
                  <td className="dim">{r.mode}</td>
                  <td className="dim">{formatPlayed(r.completedAt)}</td>
                  <td>
                    {r.replay ? (
                      <a
                        className="btn replay-dl"
                        href={`/api/replays/${r.matchId}`}
                        download={r.replay.fileName}
                        title={formatBytes(r.replay.sizeBytes)}
                      >
                        Download
                      </a>
                    ) : (
                      <span className="dim">—</span>
                    )}
                  </td>
                  <td>
                    <Link to="/replays/$matchId" params={{ matchId: r.matchId }} className="linkish">
                      View →
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {hasMore && (
            <button type="button" className="btn replay-more" disabled={loading} onClick={more}>
              {loading ? 'Loading…' : 'Older games'}
            </button>
          )}
        </>
      )}
    </main>
  );
}

function TournamentReplays() {
  const [rows, setRows] = useState<TournamentReplayRow[] | null | undefined>(undefined);
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let alive = true;
    tournamentReplayList({ data: { page: 0 } })
      .then((r) => {
        if (!alive) return;
        setRows(r.rows);
        setHasMore(r.hasMore);
      })
      .catch(() => alive && setRows(null));
    return () => {
      alive = false;
    };
  }, []);

  const more = () => {
    setLoading(true);
    tournamentReplayList({ data: { page: page + 1 } })
      .then((r) => {
        setRows((prev) => [...(prev ?? []), ...r.rows]);
        setHasMore(r.hasMore);
        setPage(page + 1);
      })
      .catch(() => setHasMore(false))
      .finally(() => setLoading(false));
  };

  return (
    <main className="replays">
      {rows === undefined ? null : rows === null ? (
        <p className="empty">Replays aren't reachable right now — they'll be back shortly.</p>
      ) : rows.length === 0 ? (
        <p className="empty">
          No tournament replays yet. Players attach them when they report a match.{' '}
          <Link to="/tournaments">See tournaments</Link>
        </p>
      ) : (
        <>
          <p className="hint t-replay-hint">
            Decided tournament matches, a replay per game. The list doesn't say who won; the match page does.
          </p>
          <table className="lb-table replay-table t-replay-table">
            <thead>
              <tr>
                <th>Players</th>
                <th>Tournament</th>
                <th>Played</th>
                <th>Replays</th>
                <th aria-label="Match" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.matchId}>
                  <td className="replay-players">
                    {r.a.name}
                    <span className="vs"> vs </span>
                    {r.b.name}
                  </td>
                  <td>
                    <Link to="/tournaments/$slug" params={{ slug: r.tournament.slug }} className="linkish">
                      {r.tournament.title}
                    </Link>
                    <div className="dim t-replay-round">{r.label}</div>
                  </td>
                  <td className="dim">{formatPlayed(r.playedAt)}</td>
                  <td>
                    <div className="t-replay-games">
                      {r.games.map((g) => (
                        <a
                          key={g.gameNo}
                          className="btn replay-dl"
                          href={`/api/tournament-replays/${r.matchId}/${g.gameNo}`}
                          download={g.fileName}
                          title={[g.mapName, g.sizeBytes !== null ? formatBytes(g.sizeBytes) : null]
                            .filter(Boolean)
                            .join(' · ')}
                        >
                          Game {g.gameNo}
                          {g.mapName && <span className="t-replay-map">{g.mapName}</span>}
                        </a>
                      ))}
                    </div>
                  </td>
                  <td>
                    <Link
                      to="/tournaments/$slug/match/$matchId"
                      params={{ slug: r.tournament.slug, matchId: r.matchId }}
                      className="linkish"
                      title="The match page shows the result"
                    >
                      Match →
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {hasMore && (
            <button type="button" className="btn replay-more" disabled={loading} onClick={more}>
              {loading ? 'Loading…' : 'Older matches'}
            </button>
          )}
        </>
      )}
    </main>
  );
}
