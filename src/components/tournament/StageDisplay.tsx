// A running or finished stage on the public page: an elimination stage as a
// bracket (upper, lower and finals in columns of rounds), a round robin as
// group tables with their matches, Swiss as one table with its rounds.
// Every match links to its own page.

import { Link } from '@tanstack/react-router';
import { FORMAT_LABEL, roundLabel } from '../../lib/tournament/labels';
import { defaultSwissRounds } from '../../lib/tournament/swiss';
import type { MatchView, PlayerRef, StageView } from '../../lib/tournament/views';

interface Props {
  slug: string;
  stage: StageView;
  multi: boolean;
  players: Map<string, PlayerRef>;
  meId: string | null;
}

export function StageDisplay({ slug, stage, multi, players, meId }: Props) {
  const elimination = stage.format === 'single' || stage.format === 'double';
  const progress = stage.format === 'swiss' && stage.status === 'active' ? swissProgress(stage) : null;
  return (
    <section className="t-section">
      <h2>
        {multi ? `Stage ${stage.stageNo}: ` : ''}
        {FORMAT_LABEL[stage.format]}
        {progress && <span className="dim t-stage-progress">{progress}</span>}
      </h2>
      {elimination ? (
        <Bracket slug={slug} stage={stage} meId={meId} />
      ) : (
        <>
          <Standings stage={stage} players={players} meId={meId} />
          <Rounds slug={slug} stage={stage} meId={meId} />
        </>
      )}
    </section>
  );
}

// "Round 2 of 3": the latest round paired, out of the stage's rounds.
function swissProgress(stage: StageView): string | null {
  const current = Math.max(0, ...stage.matches.map((m) => m.round));
  if (current === 0) return null;
  const total = stage.settings.swissRounds ?? defaultSwissRounds(stage.seeds?.length ?? 0);
  return `Round ${current} of ${total}`;
}

const SIDES: { side: string; title: string }[] = [
  { side: 'winners', title: 'Upper bracket' },
  { side: 'losers', title: 'Lower bracket' },
  { side: 'grand-final', title: 'Grand final' },
  { side: 'third-place', title: '3rd place' },
];

function Bracket({ slug, stage, meId }: { slug: string; stage: StageView; meId: string | null }) {
  const double = stage.format === 'double';
  return (
    <div className="t-bracket-wrap">
      {SIDES.map(({ side, title }) => {
        const matches = stage.matches.filter((m) => m.side === side && m.state !== 'skipped');
        if (matches.length === 0) return null;
        const rounds = [...new Set(matches.map((m) => m.round))].sort((x, y) => x - y);
        const last = Math.max(...stage.matches.filter((m) => m.side === side).map((m) => m.round));
        return (
          <div key={side} className="t-bracket-side">
            {(double || side === 'third-place') && <h3>{title}</h3>}
            <div className="t-bracket">
              {rounds.map((r) => (
                <div key={r} className="t-bracket-col">
                  <h4>{roundLabel(stage.format, side, r, last)}</h4>
                  <div className="t-bracket-matches">
                    {matches
                      .filter((m) => m.round === r)
                      .sort((x, y) => x.order - y.order)
                      .map((m) => (
                        <MatchCell key={m.id} slug={slug} m={m} meId={meId} />
                      ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function MatchCell({ slug, m, meId }: { slug: string; m: MatchView; meId: string | null }) {
  const decided = m.state === 'final' || m.state === 'forfeit' || m.state === 'bye';
  const row = (p: PlayerRef | null, games: number) => {
    const won = decided && m.winnerId !== null && m.winnerId === p?.id;
    return (
      <span className={`t-cell-row${won ? ' won' : ''}${p?.id === meId ? ' me' : ''}`}>
        <span className="t-cell-name">{p?.name ?? (m.state === 'pending' ? 'TBD' : '—')}</span>
        <span className="t-cell-score">
          {m.state === 'final'
            ? m.aGames + m.bGames > 0
              ? games
              : m.winnerId === null
                ? 'DQ'
                : won
                  ? 'W/O'
                  : ''
            : m.state === 'forfeit' && won
              ? 'W'
              : m.state === 'bye' && won
                ? 'bye'
                : ''}
        </span>
      </span>
    );
  };
  const body = (
    <>
      {row(m.a, m.aGames)}
      {row(m.b, m.bGames)}
      {(m.state === 'reported' || m.state === 'disputed') && (
        <span className="t-cell-note">{m.state === 'reported' ? 'awaiting confirmation' : 'disputed'}</span>
      )}
    </>
  );
  if (m.state === 'bye' || m.state === 'pending' || m.state === 'void') {
    return (
      <div className="t-cell" data-state={m.state}>
        {body}
      </div>
    );
  }
  return (
    <Link
      to="/tournaments/$slug/match/$matchId"
      params={{ slug, matchId: m.id }}
      className="t-cell"
      data-state={m.state}
    >
      {body}
    </Link>
  );
}

function Standings({
  stage,
  players,
  meId,
}: {
  stage: StageView;
  players: Map<string, PlayerRef>;
  meId: string | null;
}) {
  const swiss = stage.format === 'swiss';
  return (
    <div className="t-standings">
      {stage.standings.map((table, g) => (
        <div key={g} className="t-standings-group">
          {stage.standings.length > 1 && <h3>Group {g + 1}</h3>}
          <table className="lb-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Player</th>
                <th title="Matches played">P</th>
                <th title="Matches won">W</th>
                <th title="Matches lost">L</th>
                <th title="Games won–lost">Games</th>
                {swiss && <th title="Points (wins and byes)">Pts</th>}
                {swiss && <th title="Buchholz: opponents' points">Buch.</th>}
              </tr>
            </thead>
            <tbody>
              {table.map((r, i) => (
                <tr key={r.player} data-me={r.player === meId || undefined}>
                  <td>{i + 1}</td>
                  <td>{players.get(r.player)?.name ?? 'Player'}</td>
                  <td>{r.played}</td>
                  <td>{r.wins}</td>
                  <td>{r.losses}</td>
                  <td>
                    {r.gamesWon}–{r.gamesLost}
                  </td>
                  {swiss && <td>{r.points}</td>}
                  {swiss && <td className="dim">{r.buchholz}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}

function Rounds({ slug, stage, meId }: { slug: string; stage: StageView; meId: string | null }) {
  const rounds = [...new Set(stage.matches.map((m) => m.round))].sort((x, y) => x - y);
  const last = Math.max(0, ...rounds);
  return (
    <details className="t-rounds" open={stage.status === 'active'}>
      <summary className="fold-head">
        <strong>Matches</strong>
      </summary>
      {rounds.map((r) => (
        <div key={r} className="t-round">
          <h3>{roundLabel(stage.format, 'main', r, last)}</h3>
          <div className="t-cells">
            {stage.matches
              .filter((m) => m.round === r)
              .sort((x, y) => (x.group ?? 0) - (y.group ?? 0) || x.order - y.order)
              .map((m) => (
                <div key={m.id}>
                  {m.group !== null && stage.standings.length > 1 && (
                    <span className="t-cell-group">Group {m.group}</span>
                  )}
                  <MatchCell slug={slug} m={m} meId={meId} />
                </div>
              ))}
          </div>
        </div>
      ))}
    </details>
  );
}
