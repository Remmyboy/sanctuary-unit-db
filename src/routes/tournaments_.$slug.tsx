// A tournament's public page, the one hosts share: banner, what it is, when,
// the signup button, the rules, who's in, and the stages as they're played.
// Bracket and standings views and match pages arrive with the player-facing
// step (docs/tournaments-plan.md); for now a stage lists its matches.

import { useCallback, useEffect, useState } from 'react';
import { Link, createFileRoute } from '@tanstack/react-router';
import { RichDoc } from '../components/tournament/RichDoc';
import { loadMe } from '../lib/auth';
import { signInHref } from '../lib/return-to';
import { cleanDoc, docText } from '../lib/tournament/rich-doc';
import { FORMAT_LABEL, STATUS_LABEL, formatWhen, roundLabel } from '../lib/tournament/labels';
import { errorText } from '../lib/tournament/upload';
import {
  tournamentCheckIn,
  tournamentGet,
  tournamentProfile,
  tournamentSignUp,
  tournamentWithdraw,
} from '../server/tournament-fns';
import type { Me } from '../lib/ladder-types';
import type { StageView, TournamentView } from '../lib/tournament/views';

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

  useEffect(() => {
    void loadMe().then(setMe);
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
  const playing = t.entries.filter((e) => e.status === 'registered');
  const waiting = t.entries.filter((e) => e.status === 'waitlisted');

  return (
    <main className="t-page">
      <Link to="/tournaments" className="linkish back">
        ← Tournaments
      </Link>
      {t.bannerUrl && <img className="t-banner" src={t.bannerUrl} alt="" />}
      <header className="t-head">
        <div>
          <span className={`t-status t-status-${t.status}`}>{STATUS_LABEL[t.status]}</span>
          <h1 className="t-title">{t.title}</h1>
          <p className="dim">
            {t.formats.map((f) => FORMAT_LABEL[f]).join(' → ')} · hosted by {t.host.name}
            {t.startsAt && <> · starts {formatWhen(t.startsAt)}</>}
          </p>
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
        {waiting.length > 0 && (
          <p className="hint">Waitlist: {waiting.map((e) => e.player.name).join(', ')}</p>
        )}
      </section>

      {t.stages
        .filter((s) => s.status === 'active' || s.status === 'complete')
        .map((s) => (
          <StageMatches key={s.id} stage={s} multi={t.stages.length > 1} />
        ))}
    </main>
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
          <span className="dim">
            {mine?.entry === 'waitlisted' ? "You're on the waitlist." : "You're signed up."}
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

function StageMatches({ stage, multi }: { stage: StageView; multi: boolean }) {
  const groups = new Map<string, typeof stage.matches>();
  for (const m of stage.matches) {
    if (m.state === 'skipped') continue;
    const k = `${m.side}:${m.round}`;
    groups.set(k, [...(groups.get(k) ?? []), m]);
  }
  const roundsPerSide = (side: string) =>
    Math.max(...stage.matches.filter((m) => m.side === side).map((m) => m.round));
  return (
    <section className="t-section">
      <h2>
        {multi ? `Stage ${stage.stageNo}: ` : ''}
        {FORMAT_LABEL[stage.format]}
      </h2>
      {[...groups.entries()].map(([k, matches]) => {
        const [side, round] = [matches[0].side, matches[0].round];
        return (
          <div key={k} className="t-round">
            <h3>{roundLabel(stage.format, side, round, roundsPerSide(side))}</h3>
            <ul className="t-matches">
              {matches.map((m) => (
                <li key={m.id} data-state={m.state}>
                  {m.group !== null && <span className="dim">Group {m.group} · </span>}
                  <span className={m.winnerId && m.winnerId === m.a?.id ? 't-won' : undefined}>
                    {m.a?.name ?? (m.state === 'pending' ? 'TBD' : 'bye')}
                  </span>
                  {m.state === 'final' ? ` ${m.aGames}–${m.bGames} ` : ' vs '}
                  <span className={m.winnerId && m.winnerId === m.b?.id ? 't-won' : undefined}>
                    {m.b?.name ?? (m.state === 'pending' ? 'TBD' : 'bye')}
                  </span>
                  {m.state === 'forfeit' && <span className="dim"> (forfeit)</span>}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      {stage.status === 'active' && stage.matches.length > 0 && (
        <p className="hint">Bracket and standings views, and reporting results, are on their way.</p>
      )}
    </section>
  );
}
