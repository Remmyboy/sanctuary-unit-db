// Tournaments: the signed-in player's open matches, the tournaments open or
// running, past ones, and (for hosts) their own, with the button that starts
// a new one (docs/tournaments-plan.md).

import { useEffect, useState } from 'react';
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router';
import { PageHead } from '../components/PageHead';
import { loadMe } from '../lib/auth';
import { FORMAT_LABEL, STATUS_LABEL, formatWhen, fromNow, isPast } from '../lib/tournament/labels';
import { errorText } from '../lib/tournament/upload';
import { tournamentCreate, tournamentMyMatches, tournamentsList } from '../server/tournament-fns';
import type { Me } from '../lib/ladder-types';
import type { MyMatchView, TournamentSummary } from '../lib/tournament/views';

type Scope = 'open' | 'past' | 'mine';

export const Route = createFileRoute('/tournaments')({
  ssr: false,
  validateSearch: (raw: Record<string, unknown>): { show?: Scope } => ({
    show: raw.show === 'past' || raw.show === 'mine' ? raw.show : undefined,
  }),
  head: () => ({ meta: [{ title: 'Tournaments — SanctuaryDB' }] }),
  component: TournamentsPage,
});

function TournamentsPage() {
  const { show } = Route.useSearch();
  const scope: Scope = show ?? 'open';
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  useEffect(() => {
    void loadMe().then(setMe);
  }, []);
  const isHost = !!me && (me.isHost || me.isAdmin);

  return (
    <>
      <PageHead
        art="ladder"
        eyebrow="Multiplayer"
        title="Tournaments"
        aside={isHost ? <NewTournament /> : undefined}
      >
        Community tournaments: sign up, arrange your games with your opponent, play them, and report the
        result.
      </PageHead>
      {me && me.tournamentMatches > 0 && <MyMatches />}
      <div className="toolbar">
        <div className="chips" role="group" aria-label="Show">
          <Link to="/tournaments" search={{}} className="chip" aria-pressed={scope === 'open'}>
            Open &amp; running
          </Link>
          <Link to="/tournaments" search={{ show: 'past' }} className="chip" aria-pressed={scope === 'past'}>
            Past
          </Link>
          {isHost && (
            <Link
              to="/tournaments"
              search={{ show: 'mine' }}
              className="chip"
              aria-pressed={scope === 'mine'}
            >
              Hosted by me
            </Link>
          )}
        </div>
        {isHost && (
          <Link to="/tournaments/maps" className="linkish">
            Map library
          </Link>
        )}
      </div>
      <TournamentList key={scope} scope={scope} />
    </>
  );
}

function NewTournament() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) {
    return (
      <button type="button" className="btn primary" onClick={() => setOpen(true)}>
        New tournament
      </button>
    );
  }
  return (
    <form
      className="t-new"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        tournamentCreate({ data: { title } })
          .then(({ slug }) => navigate({ to: '/tournaments/$slug/manage', params: { slug } }))
          .catch((err) => {
            setError(errorText(err));
            setBusy(false);
          });
      }}
    >
      <input
        className="t-input"
        autoFocus
        placeholder="Tournament name"
        maxLength={80}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
      />
      <button type="submit" className="btn primary" disabled={busy || title.trim().length < 3}>
        Create
      </button>
      {error && <p className="t-error">{error}</p>}
    </form>
  );
}

function TournamentList({ scope }: { scope: Scope }) {
  const [rows, setRows] = useState<TournamentSummary[] | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    tournamentsList({ data: { scope } })
      .then((r) => alive && setRows(r))
      .catch(() => alive && setRows(null));
    return () => {
      alive = false;
    };
  }, [scope]);

  return (
    <main className="t-list">
      {rows === undefined ? null : rows === null ? (
        <p className="empty">Tournaments aren't reachable right now. They'll be back shortly.</p>
      ) : rows.length === 0 ? (
        <p className="empty">
          {scope === 'open'
            ? 'No tournaments are open right now.'
            : scope === 'past'
              ? 'No finished tournaments yet.'
              : "You haven't created a tournament yet."}
        </p>
      ) : (
        <div className="t-cards">
          {rows.map((t) => (
            <Link key={t.id} to="/tournaments/$slug" params={{ slug: t.slug }} className="t-card">
              <span className={`t-status t-status-${t.status}`}>{STATUS_LABEL[t.status]}</span>
              <strong className="t-card-title">{t.title}</strong>
              <span className="dim">
                {t.formats.map((f) => FORMAT_LABEL[f]).join(' → ')} · hosted by {t.host.name}
              </span>
              <span className="t-card-meta">
                <span>
                  {t.players}
                  {t.signupCap ? ` / ${t.signupCap}` : ''} players
                </span>
                <CardWhen t={t} />
              </span>
            </Link>
          ))}
        </div>
      )}
    </main>
  );
}

// Signups: when it starts. Running: when it started. Finished: when it ended.
function CardWhen({ t }: { t: TournamentSummary }) {
  if (t.status === 'finished') return t.finishedAt ? <span>Finished {formatWhen(t.finishedAt)}</span> : null;
  if (!t.startsAt) return null;
  const started = t.status === 'active' || isPast(t.startsAt);
  return (
    <span>
      {started ? 'Started' : 'Starts'} {formatWhen(t.startsAt)}
    </span>
  );
}

const WAITING: Record<NonNullable<MyMatchView['waitingOnMe']>, string> = {
  report: 'Report the result',
  confirm: 'Confirm the result',
  schedule: 'Answer a time offer',
};

function MyMatches() {
  const [rows, setRows] = useState<MyMatchView[]>([]);
  useEffect(() => {
    void tournamentMyMatches()
      .then(setRows)
      .catch(() => {});
  }, []);
  if (rows.length === 0) return null;
  return (
    <section className="t-list t-my-matches">
      <h2>Your matches</h2>
      <ul>
        {rows.map((m) => (
          <li key={m.matchId}>
            <Link
              to="/tournaments/$slug/match/$matchId"
              params={{ slug: m.tournament.slug, matchId: m.matchId }}
              className="t-my-match"
            >
              <span className="t-my-match-who">
                <span>
                  vs <strong>{m.opponent?.name ?? 'TBD'}</strong>
                </span>
                <span className="dim">{m.tournament.title}</span>
              </span>
              <span className="t-my-match-when">
                {m.waitingOnMe ? (
                  <span className="badge warn">{WAITING[m.waitingOnMe]}</span>
                ) : m.state === 'reported' ? (
                  <span className="badge">Waiting for your opponent to confirm</span>
                ) : m.state === 'disputed' ? (
                  <span className="badge warn">Disputed: the director decides</span>
                ) : null}
                {m.scheduledAt ? (
                  <span>Playing {formatWhen(m.scheduledAt)}</span>
                ) : (
                  m.state === 'ready' && !m.waitingOnMe && <span className="dim">No time agreed</span>
                )}
                {m.deadline && (
                  <span className={isPast(m.deadline) ? 't-overdue' : 'dim'}>
                    {isPast(m.deadline) ? 'Deadline passed ' : 'Deadline '}
                    {fromNow(m.deadline)}
                  </span>
                )}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
