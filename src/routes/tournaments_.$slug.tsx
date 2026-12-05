// A tournament's public page, the one hosts share: banner, what it is, when,
// the signup button, the rules, who's in, the stages as they're played
// (brackets and standings, each match linking to its page), and the final
// places once it's over.

import { useCallback, useEffect, useState } from 'react';
import { Link, createFileRoute } from '@tanstack/react-router';
import { RichDoc } from '../components/tournament/RichDoc';
import { StageDisplay } from '../components/tournament/StageDisplay';
import { loadMe } from '../lib/auth';
import { signInHref } from '../lib/return-to';
import { cleanDoc, docText } from '../lib/tournament/rich-doc';
import { FORMAT_LABEL, formatWhen, fromNow, isPast, statusLabel } from '../lib/tournament/labels';
import { errorText } from '../lib/tournament/upload';
import {
  tournamentCheckIn,
  tournamentGet,
  tournamentMyMatches,
  tournamentProfile,
  tournamentSignUp,
  tournamentWithdraw,
} from '../server/tournament-fns';
import type { Me } from '../lib/ladder-types';
import type { MatchView, MyMatchView, PlayerRef, TournamentView } from '../lib/tournament/views';

export const Route = createFileRoute('/tournaments_/$slug')({
  ssr: false,
  loader: ({ params }): Promise<TournamentView | null> =>
    tournamentGet({ data: { slug: params.slug } }).catch(() => null),
  head: ({ loaderData }) => ({
    meta: [
      { title: `${loaderData?.title ?? 'Tournament'} — SanctuaryDB` },
      ...(loaderData
        ? [
            {
              name: 'description',
              content: docText(cleanDoc(loaderData.description), 200) || 'A Sanctuary tournament.',
            },
          ]
        : []),
    ],
  }),
  component: TournamentPage,
});

function TournamentPage() {
  const initial = Route.useLoaderData();
  const { slug } = Route.useParams();
  const [t, setT] = useState<TournamentView | null>(initial);
  const [me, setMe] = useState<Me | null>(null);
  // What each of the viewer's open matches is waiting on (a time offer to
  // answer, a report to confirm): the public view doesn't carry that.
  const [waiting, setWaiting] = useState<Map<string, MyMatchView['waitingOnMe']>>(new Map());

  useEffect(() => {
    void loadMe().then((m) => {
      setMe(m);
      if (m && m.tournamentMatches > 0) {
        tournamentMyMatches()
          .then((rows) => setWaiting(new Map(rows.map((r) => [r.matchId, r.waitingOnMe]))))
          .catch(() => {});
      }
    });
  }, []);
  // A new loader result (another slug) replaces what's shown.
  const [shown, setShown] = useState(initial);
  if (shown !== initial) {
    setShown(initial);
    setT(initial);
  }

  const reload = useCallback(
    () =>
      tournamentGet({ data: { slug } })
        .then(setT)
        .catch(() => {}),
    [slug],
  );

  if (!t) {
    return (
      <main className="profile">
        <p className="empty">
          No tournament here. <Link to="/tournaments">See all tournaments</Link>
        </p>
      </main>
    );
  }

  const doc = cleanDoc(t.description);
  const refs = new Map<string, PlayerRef>(t.entries.map((e) => [e.player.id, e.player]));
  const meId = me?.playerId ?? null;
  const myMatches = meId
    ? t.stages
        .flatMap((s) => s.matches)
        .filter(
          (m) =>
            ['ready', 'reported', 'disputed'].includes(m.state) && (m.a?.id === meId || m.b?.id === meId),
        )
        .sort((x, y) => (x.deadline ?? '~').localeCompare(y.deadline ?? '~'))
    : [];
  const playing = t.entries.filter((e) => e.status === 'registered');
  const waitlist = t.entries.filter((e) => e.status === 'waitlisted');

  return (
    <main className="t-page">
      <Link to="/tournaments" className="linkish back">
        ← Tournaments
      </Link>
      {t.bannerUrl && <img className="t-banner" src={t.bannerUrl} alt="" />}
      <header className="t-head">
        <div>
          <span className={`t-status t-status-${t.status}`}>{statusLabel(t)}</span>
          <h1 className="t-title">{t.title}</h1>
          <p className="dim">
            {t.formats.map((f) => FORMAT_LABEL[f]).join(' → ')} · hosted by {t.host.name}
            {t.status === 'finished' && t.finishedAt ? (
              <> · finished {formatWhen(t.finishedAt)}</>
            ) : (
              t.startsAt && (
                <>
                  {' '}
                  · {t.status === 'active' || isPast(t.startsAt) ? 'started' : 'starts'}{' '}
                  {formatWhen(t.startsAt)}
                </>
              )
            )}
          </p>
          <SignupFacts t={t} />
          {t.streamUrl && (
            <a href={t.streamUrl} target="_blank" rel="noreferrer" className="linkish">
              Watch the stream ↗
            </a>
          )}
        </div>
        <div className="t-head-actions">
          {t.me?.isDirector && (
            <Link to="/tournaments/$slug/manage" params={{ slug: t.slug }} className="btn">
              Manage
            </Link>
          )}
          <SignupPanel t={t} me={me} onChange={reload} />
        </div>
      </header>

      {myMatches.length > 0 && (
        <div className="t-callouts">
          {myMatches.map((m) => (
            <MyMatchCallout key={m.id} slug={t.slug} m={m} meId={meId!} waiting={waiting.get(m.id) ?? null} />
          ))}
        </div>
      )}

      {t.placements.length > 0 && (
        <section className="t-section">
          <h2>Final standings</h2>
          <ol className="t-placements">
            {t.placements.map((p) => (
              <li key={p.playerId} data-place={p.place <= 3 ? p.place : undefined}>
                <span className="t-place">{p.label}</span>
                <Link to="/ladder/player/$steamId" params={{ steamId: refs.get(p.playerId)?.steamId ?? '' }}>
                  {refs.get(p.playerId)?.name ?? 'Player'}
                </Link>
              </li>
            ))}
          </ol>
        </section>
      )}

      {[...t.stages]
        .filter((s) => s.status === 'active' || s.status === 'complete')
        .reverse()
        .map((s) => (
          <StageDisplay
            key={s.id}
            slug={t.slug}
            stage={s}
            multi={t.stages.length > 1}
            players={refs}
            meId={meId}
          />
        ))}

      <RichDoc doc={doc} />

      <section className="t-section">
        <h2>
          Players{' '}
          <span className="dim">
            {playing.length}
            {t.signupCap ? ` / ${t.signupCap}` : ''}
          </span>
        </h2>
        {playing.length === 0 ? (
          <p className="hint">Nobody has signed up yet.</p>
        ) : (
          <ol className="t-players">
            {playing.map((e) => (
              <li key={e.player.id}>
                <Link to="/ladder/player/$steamId" params={{ steamId: e.player.steamId }}>
                  {e.player.name}
                </Link>
                {t.status === 'checkin' && e.checkedIn && <span className="badge">checked in</span>}
              </li>
            ))}
          </ol>
        )}
        {waitlist.length > 0 && (
          <p className="hint">Waitlist: {waitlist.map((e) => e.player.name).join(', ')}</p>
        )}
      </section>
    </main>
  );
}

// One of the viewer's open matches: who, what's next, and the deadline.
function MyMatchCallout({
  slug,
  m,
  meId,
  waiting,
}: {
  slug: string;
  m: MatchView;
  meId: string;
  waiting: MyMatchView['waitingOnMe'];
}) {
  const opponent = m.a?.id === meId ? m.b : m.a;
  const next =
    waiting === 'schedule'
      ? `Answer ${opponent?.name ?? 'your opponent'}’s time offer`
      : waiting === 'confirm'
        ? 'Confirm the reported result'
        : waiting === 'report'
          ? 'Report the result'
          : m.state === 'reported'
            ? 'Result reported: waiting for your opponent'
            : m.state === 'disputed'
              ? 'Disputed: the director decides'
              : m.scheduledAt
                ? `Playing ${formatWhen(m.scheduledAt)}`
                : 'Arrange a time with your opponent';
  return (
    <Link to="/tournaments/$slug/match/$matchId" params={{ slug, matchId: m.id }} className="t-callout">
      <span>
        <strong>Your match</strong> vs {opponent?.name ?? 'TBD'}
      </span>
      <span className="t-callout-meta">
        <span className={waiting ? 'badge warn' : undefined}>{next}</span>
        {m.deadline && (
          <span className={isPast(m.deadline) ? 't-overdue' : 'dim'}>
            {isPast(m.deadline) ? 'Deadline passed ' : 'Deadline '}
            {fromNow(m.deadline)}
          </span>
        )}
        <span aria-hidden="true">→</span>
      </span>
    </Link>
  );
}

// While signups are open: places left and when check-in runs.
function SignupFacts({ t }: { t: TournamentView }) {
  if (t.status !== 'signups' && t.status !== 'checkin') return null;
  const facts: string[] = [];
  const cutoffPassed = t.signupsCloseAt !== null && isPast(t.signupsCloseAt);
  if (t.signupsCloseAt !== null) {
    facts.push(
      cutoffPassed
        ? 'Signups have closed'
        : `Signups close ${formatWhen(t.signupsCloseAt)} (${fromNow(t.signupsCloseAt)})`,
    );
  }
  if (t.signupCap !== null && !cutoffPassed) {
    const left = t.signupCap - t.players;
    facts.push(
      left > 0
        ? `${left} of ${t.signupCap} place${t.signupCap === 1 ? '' : 's'} left`
        : 'Full: new signups join the waitlist',
    );
  }
  if (t.checkinEnabled && t.checkinOpensAt && t.checkinClosesAt) {
    const closes = new Date(t.checkinClosesAt).toLocaleTimeString(undefined, {
      hour: '2-digit',
      minute: '2-digit',
    });
    facts.push(
      t.status === 'checkin'
        ? `Check-in is open until ${closes}: players who don't check in are dropped`
        : `Check in between ${formatWhen(t.checkinOpensAt)} and ${closes} to keep your place`,
    );
  }
  if (facts.length === 0) return null;
  return (
    <ul className="t-facts">
      {facts.map((f) => (
        <li key={f}>{f}</li>
      ))}
    </ul>
  );
}

function SignupPanel({
  t,
  me,
  onChange,
}: {
  t: TournamentView;
  me: Me | null;
  onChange: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = t.status === 'signups' || t.status === 'checkin';

  const run = (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    fn()
      .then(onChange)
      .catch((e) => setError(errorText(e)))
      .finally(() => setBusy(false));
  };

  if (!open) return null;
  if (!me) {
    if (t.signupsCloseAt !== null && isPast(t.signupsCloseAt)) return null;
    return (
      <a className="steam-signin" href={signInHref()}>
        Sign in through Steam to sign up
      </a>
    );
  }
  const mine = t.me;
  if (mine?.needsProfile && mine.canSignUp) {
    return <ProfileForm onSaved={onChange} />;
  }
  const inIt = mine?.entry === 'registered' || mine?.entry === 'waitlisted';
  return (
    <div className="t-signup">
      {mine?.canSignUp && (
        <button
          type="button"
          className="btn primary"
          disabled={busy}
          onClick={() => run(() => tournamentSignUp({ data: { id: t.id } }))}
        >
          {t.signupCap !== null && t.players >= t.signupCap ? 'Join the waitlist' : 'Sign up'}
        </button>
      )}
      {inIt && (
        <>
          <span className={mine?.entry === 'waitlisted' ? 't-entry waitlisted' : 't-entry'}>
            {mine?.entry === 'waitlisted' ? "You're on the waitlist" : "✓ You're signed up"}
          </span>
          {t.status === 'checkin' &&
            (mine?.checkedIn ? (
              <span className="badge">Checked in</span>
            ) : (
              <button
                type="button"
                className="btn primary"
                disabled={busy}
                onClick={() => run(() => tournamentCheckIn({ data: { id: t.id } }))}
              >
                Check in
              </button>
            ))}
          <button
            type="button"
            className="linkish danger"
            disabled={busy}
            onClick={() => {
              if (window.confirm('Withdraw from this tournament?')) {
                run(() => tournamentWithdraw({ data: { id: t.id } }));
              }
            }}
          >
            Withdraw
          </button>
        </>
      )}
      {mine?.entry === 'removed' && (
        <span className="dim">The director removed you from this tournament.</span>
      )}
      {error && <p className="t-error">{error}</p>}
    </div>
  );
}

// Discord handle and timezone, asked once before a player's first signup.
export function ProfileForm({ onSaved }: { onSaved: () => Promise<void> }) {
  const [discord, setDiscord] = useState('');
  const [tz, setTz] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [tz];
  return (
    <form
      className="t-profile"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        tournamentProfile({ data: { discordHandle: discord, timezone: tz } })
          .then(onSaved)
          .catch((err) => setError(errorText(err)))
          .finally(() => setBusy(false));
      }}
    >
      <p className="hint">
        Before you sign up: your opponents arrange games with you on Discord, and see times in your timezone.
      </p>
      <label className="t-field">
        <span>Discord handle</span>
        <input
          className="t-input"
          value={discord}
          maxLength={40}
          onChange={(e) => setDiscord(e.target.value)}
        />
      </label>
      <label className="t-field">
        <span>Timezone</span>
        <select className="t-input" value={tz} onChange={(e) => setTz(e.target.value)}>
          {zones.map((z) => (
            <option key={z} value={z}>
              {z.replace(/_/g, ' ')}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className="btn primary" disabled={busy || discord.trim().length < 2}>
        Save and continue
      </button>
      {error && <p className="t-error">{error}</p>}
    </form>
  );
}
