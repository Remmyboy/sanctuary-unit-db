// Ranked v2: the season leaderboard. Hidden until the first season starts
// (the server answers null to everyone but the admin, who sees a preview
// banner); queueing happens in the game, never here.

import { useEffect, useState } from 'react';
import { Link, createFileRoute } from '@tanstack/react-router';
import { HeadStat, PageHead } from '../components/PageHead';
import { RankBadge, TIER_COLOURS } from '../components/RankBadge';
import { NotOpen, PreviewBanner, countdown } from '../components/RankedShared';
import { rankedLeaderboard, rankedStatus } from '../server/ranked-fns';
import { TIERS, isTierId, type TierId } from '../lib/ranked/tiers';
import type { LeaderboardEntry, RankedStatusView, SeasonView } from '../lib/ranked/types';
import { str } from '../lib/search';
import { useNow } from '../lib/use-now';

interface RankedSearch {
  season?: string;
  tier?: string;
}

export const Route = createFileRoute('/ranked')({
  ssr: false,
  validateSearch: (raw: Record<string, unknown>): RankedSearch => ({
    season: str(raw.season),
    tier: str(raw.tier),
  }),
  head: () => ({
    meta: [
      { title: 'Ranked — SanctuaryDB' },
      {
        name: 'description',
        content: 'The ranked ladder for Sanctuary: Shattered Sun — tiers, seasons and standings.',
      },
    ],
  }),
  component: RankedPage,
});

function RankedPage() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const now = useNow();
  const [status, setStatus] = useState<RankedStatusView | null | undefined>(undefined);
  const [board, setBoard] = useState<
    { season: SeasonView | null; seasons: SeasonView[]; entries: LeaderboardEntry[] } | null | undefined
  >(undefined);
  const seasonId = search.season ? Number(search.season) : null;
  const tier: TierId | null = isTierId(search.tier) ? search.tier : null;

  useEffect(() => {
    rankedStatus()
      .then(setStatus)
      .catch(() => setStatus(null));
  }, []);
  useEffect(() => {
    rankedLeaderboard({ data: { seasonId, tier } })
      .then(setBoard)
      .catch(() => setBoard(null));
  }, [seasonId, tier]);

  if (board === undefined || status === undefined) return <main className="profile" />;
  if (board === null) return <NotOpen />;

  const season = board.season;
  const next = status?.nextSeason;
  const setSearch = (s: RankedSearch) => void navigate({ search: { ...search, ...s } });

  return (
    <>
      <PageHead
        art="ladder"
        eyebrow="Multiplayer"
        title="Ranked"
        aside={
          <>
            <HeadStat value={status?.open ? status.inQueue : '—'} label="In queue" colour="var(--good)" />
            <HeadStat value={board.entries.length || '—'} label="Ranked players" />
          </>
        }
      >
        {season ? `${season.name}. ` : ''}Queue from the ranked menu in the game. Climb from Hedgehog to
        Babel, then into Titan.
      </PageHead>
      <main className="ranked">
        <PreviewBanner status={status} />
        <section className="ranked-season">
          {status?.open && season ? (
            <p>
              <strong>{season.name}</strong> ends in {countdown(Date.parse(season.endsAt), now)}.
            </p>
          ) : next ? (
            <p>
              <strong>{next.name}</strong> starts in {countdown(Date.parse(next.startsAt), now)}.
            </p>
          ) : (
            <p className="dim">No season is running.</p>
          )}
          {board.seasons.length > 1 && (
            <select
              value={season?.id ?? ''}
              onChange={(e) => setSearch({ season: e.target.value || undefined })}
              aria-label="Season"
            >
              {board.seasons.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          )}
        </section>

        <nav className="chips ranked-tiers" aria-label="Filter by tier">
          <button
            type="button"
            className="chip"
            aria-pressed={!tier}
            onClick={() => setSearch({ tier: undefined })}
          >
            All
          </button>
          {[...TIERS].reverse().map((t) => (
            <button
              key={t.id}
              type="button"
              className="chip"
              aria-pressed={tier === t.id}
              style={{ ['--rank' as string]: TIER_COLOURS[t.id] }}
              onClick={() => setSearch({ tier: t.id })}
            >
              <RankBadge tier={t.id} division={null} size={20} />
              {t.name}
            </button>
          ))}
        </nav>

        {board.entries.length === 0 ? (
          <p className="empty">Nobody has placed{tier ? ' in this tier' : ''} yet.</p>
        ) : (
          <table className="lb-table ranked-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Player</th>
                <th>Rank</th>
                <th className="num">LP</th>
                <th className="num">W–L</th>
                <th className="num">Win %</th>
              </tr>
            </thead>
            <tbody>
              {board.entries.map((e) => (
                <tr key={e.steamId} data-podium={e.position <= 3 ? e.position : undefined}>
                  <td className="lb-rank">{e.position}</td>
                  <td>
                    <Link
                      to="/ranked/player/$steamId"
                      params={{ steamId: e.steamId }}
                      className="ranked-player"
                    >
                      {e.avatarUrl && <img src={e.avatarUrl} alt="" width={24} height={24} />}
                      {e.name}
                    </Link>
                  </td>
                  <td>
                    <span className="ranked-rank">
                      <RankBadge tier={e.tier} division={e.division} size={28} />
                      {e.label}
                    </span>
                  </td>
                  <td className="num">{e.lp}</td>
                  <td className="num">
                    {e.wins}–{e.losses}
                  </td>
                  <td className="num">{Math.round((100 * e.wins) / Math.max(1, e.wins + e.losses))}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </main>
    </>
  );
}
