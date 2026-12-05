// The director's page for one tournament: where it is in its lifecycle and
// the next move, the public page's details and text, the stage plan, the
// players and their seeding, and each round's best-of, deadline and maps.
// The server functions check the director on every call; this page only
// decides what to show.

import { useCallback, useEffect, useState } from 'react';
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router';
import { RichEditor } from '../components/tournament/RichEditor';
import {
  FORMAT_LABEL,
  ENTRY_LABEL,
  formatWhen,
  fromLocalInput,
  fromNow,
  isPast,
  roundLabel,
  statusLabel,
  toLocalInput,
} from '../lib/tournament/labels';
import { STAGE_FORMATS, stageRounds, type StageFormat, type StageSettings } from '../lib/tournament/stage';
import { errorText, putFile } from '../lib/tournament/upload';
import {
  mapLibrary,
  officialMaps,
  tournamentAddPlayer,
  tournamentAdvance,
  tournamentDelete,
  tournamentGet,
  tournamentImageUpload,
  tournamentQueue,
  tournamentMove,
  tournamentRemovePlayer,
  tournamentSetBanner,
  tournamentSetRound,
  tournamentSetSeeds,
  tournamentSetStages,
  tournamentStartStage,
  tournamentUpdate,
} from '../server/tournament-fns';
import type { DirectorMove } from '../server/tournaments';
import type { LibraryMap } from '../server/tournament-uploads';
import { DirectorActions } from '../components/tournament/DirectorPanel';
import type { AttentionView, Json, RoundView, StageView, TournamentView } from '../lib/tournament/views';

export const Route = createFileRoute('/tournaments_/$slug_/manage')({
  ssr: false,
  head: () => ({
    meta: [{ title: 'Manage tournament — SanctuaryDB' }, { name: 'robots', content: 'noindex' }],
  }),
  component: ManagePage,
});

// Runs a server call with a busy flag and an error line.
function useAction(after: () => Promise<unknown>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(
    async (fn: () => Promise<unknown>) => {
      setBusy(true);
      setError(null);
      try {
        await fn();
        await after();
        return true;
      } catch (e) {
        setError(errorText(e));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [after],
  );
  return { busy, error, run, setError };
}

function ManagePage() {
  const { slug } = Route.useParams();
  const [t, setT] = useState<TournamentView | null | undefined>(undefined);
  const reload = useCallback(
    () =>
      tournamentGet({ data: { slug } })
        .then(setT)
        .catch(() => setT(null)),
    [slug],
  );
  useEffect(() => {
    void reload();
  }, [reload]);

  if (t === undefined) return <main className="t-page" />;
  if (!t || !t.me?.isDirector) {
    return (
      <main className="profile">
        <p className="empty">
          Only this tournament's director can manage it. <Link to="/tournaments">All tournaments</Link>
        </p>
      </main>
    );
  }

  return (
    <main className="t-page t-manage">
      <Link to="/tournaments/$slug" params={{ slug }} className="linkish back">
        ← Public page
      </Link>
      <StatusBar t={t} reload={reload} />
      {t.status === 'active' && <AttentionSection t={t} reload={reload} />}
      <DetailsSection t={t} reload={reload} />
      <StagesSection t={t} reload={reload} />
      <PlayersSection t={t} reload={reload} />
      <RoundsSection t={t} reload={reload} />
    </main>
  );
}

// ---- status and the next move -------------------------------------------------

function StatusBar({ t, reload }: { t: TournamentView; reload: () => Promise<void> }) {
  const navigate = useNavigate();
  const { busy, error, run } = useAction(reload);
  const [copied, setCopied] = useState(false);
  const shareUrl = typeof window === 'undefined' ? '' : `${window.location.origin}/tournaments/${t.slug}`;

  const move = (m: DirectorMove, confirm?: string) => {
    if (confirm && !window.confirm(confirm)) return;
    void run(() => tournamentMove({ data: { id: t.id, move: m } }));
  };

  const seedingStage = t.stages.find((s) => s.status === 'seeding');
  const lastComplete = [...t.stages].reverse().find((s) => s.status === 'complete');
  const canAdvance =
    t.status === 'active' &&
    !t.stages.some((s) => s.status === 'active' || s.status === 'seeding') &&
    !!lastComplete &&
    t.stages.some((s) => s.stageNo === lastComplete.stageNo + 1 && s.status === 'pending');

  const actions: React.ReactNode[] = [];
  const button = (label: string, onClick: () => void, primary = false, danger = false) => (
    <button
      key={label}
      type="button"
      className={`btn${primary ? ' primary' : ''}${danger ? ' danger' : ''}`}
      disabled={busy}
      onClick={onClick}
    >
      {label}
    </button>
  );
  switch (t.status) {
    case 'draft':
      actions.push(
        button('Open signups', () => move('open-signups', 'Publish the page and open signups?'), true),
      );
      actions.push(
        button(
          'Delete draft',
          () => {
            if (!window.confirm('Delete this draft for good?')) return;
            void run(async () => {
              await tournamentDelete({ data: { id: t.id } });
              await navigate({ to: '/tournaments', search: { show: 'mine' } });
            });
          },
          false,
          true,
        ),
      );
      break;
    case 'signups':
      if (t.checkinEnabled) actions.push(button('Open check-in now', () => move('open-checkin')));
      actions.push(
        button(
          'Close signups and seed',
          () => move('close-signups', 'Close signups and move to seeding?'),
          true,
        ),
      );
      if (t.players === 0) actions.push(button('Back to draft', () => move('back-to-draft')));
      break;
    case 'checkin':
      actions.push(
        button(
          'Close check-in and seed',
          () => move('close-signups', 'Close check-in? Players who haven’t checked in are dropped.'),
          true,
        ),
      );
      actions.push(button('Reopen signups', () => move('reopen-signups')));
      break;
    case 'seeding':
      actions.push(
        button(
          'Start the tournament',
          () => {
            if (window.confirm('Lock the seeding and start? The first matches open straight away.')) {
              void run(() => tournamentStartStage({ data: { id: t.id } }));
            }
          },
          true,
        ),
      );
      actions.push(button('Reopen signups', () => move('reopen-signups')));
      break;
    case 'active':
      if (seedingStage) {
        actions.push(
          button(
            `Start stage ${seedingStage.stageNo}`,
            () => {
              if (window.confirm(`Lock stage ${seedingStage.stageNo}'s seeding and start it?`)) {
                void run(() => tournamentStartStage({ data: { id: t.id } }));
              }
            },
            true,
          ),
        );
      } else if (canAdvance) {
        actions.push(
          button(
            `Advance to stage ${lastComplete!.stageNo + 1}`,
            () => void run(() => tournamentAdvance({ data: { id: t.id } })),
            true,
          ),
        );
      }
      break;
  }
  if (t.status !== 'draft' && t.status !== 'finished' && t.status !== 'cancelled') {
    actions.push(
      button(
        'Cancel tournament',
        () =>
          move(
            'cancel',
            'Cancel this tournament? This can’t be undone; the page stays up, marked cancelled.',
          ),
        false,
        true,
      ),
    );
  }

  return (
    <header className="t-head t-statusbar">
      <div>
        <span className={`t-status t-status-${t.status}`}>{statusLabel(t)}</span>
        <h1 className="t-title">{t.title}</h1>
        <p className="hint">
          {t.status === 'signups' && t.signupsCloseAt !== null && isPast(t.signupsCloseAt)
            ? 'Signups have closed. Open check-in or move to seeding when you’re ready.'
            : NEXT_HINT[t.status]}
        </p>
        {t.status !== 'draft' && (
          <p className="t-share">
            <code>{shareUrl}</code>
            <button
              type="button"
              className="linkish"
              onClick={() =>
                void navigator.clipboard.writeText(shareUrl).then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                })
              }
            >
              {copied ? 'Copied' : 'Copy link'}
            </button>
          </p>
        )}
      </div>
      <div className="t-head-actions">
        {actions}
        {error && <p className="t-error">{error}</p>}
      </div>
    </header>
  );
}

const NEXT_HINT: Record<TournamentView['status'], string> = {
  draft: 'Only you can see this. Set up the page, stages and rounds, then open signups.',
  signups: 'Players can sign up from the public page. Share the link.',
  checkin: 'Signed-up players need to check in. Anyone who hasn’t when it closes is dropped.',
  seeding:
    'Signups are closed. Check the seed order and that every round has its maps, then start the tournament.',
  active: 'Matches are open. Players arrange their games and report results.',
  finished: 'All done. You can still correct results.',
  cancelled: 'This tournament was cancelled.',
};

// ---- matches that need the director ---------------------------------------------

const REASON_LABEL: Record<AttentionView['reason'], string> = {
  disputed: 'Disputed',
  overdue: 'Overdue',
  unscheduled: 'No time agreed',
};

function AttentionSection({ t, reload }: { t: TournamentView; reload: () => Promise<void> }) {
  const [queue, setQueue] = useState<AttentionView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () =>
      tournamentQueue({ data: { id: t.id } })
        .then(setQueue)
        .catch((e) => setError(errorText(e))),
    [t.id],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const after = async () => {
    await Promise.all([load(), reload()]);
  };

  return (
    <section className="t-section">
      <h2>Needs attention {queue && queue.length > 0 && <span className="dim">{queue.length}</span>}</h2>
      {error && <p className="t-error">{error}</p>}
      {queue?.length === 0 && (
        <p className="hint">
          Nothing right now. Disputes, overdue matches and matches with no time agreed 48 hours before their
          deadline show up here.
        </p>
      )}
      <ul className="t-queue">
        {queue?.map((q) => (
          <li key={q.matchId} className="t-queue-row">
            <div className="t-queue-head">
              <span className={`t-reason t-reason-${q.reason}`}>{REASON_LABEL[q.reason]}</span>
              <Link
                to="/tournaments/$slug/match/$matchId"
                params={{ slug: t.slug, matchId: q.matchId }}
                className="linkish"
              >
                {q.a?.name} vs {q.b?.name}
              </Link>
              <span className="dim">{q.label}</span>
              {q.deadline && (
                <span className={isPast(q.deadline) ? 't-overdue' : 'dim'}>
                  {q.extended ? 'Extended deadline' : 'Deadline'} {formatWhen(q.deadline)} (
                  {fromNow(q.deadline)})
                </span>
              )}
              {q.reason === 'disputed' && <span className="dim">The reason is in the match thread.</span>}
            </div>
            <DirectorActions
              matchId={q.matchId}
              a={q.a}
              b={q.b}
              played={q.state !== 'ready'}
              canDecide
              canExtend
              deadline={q.deadline}
              extended={q.extended}
              after={after}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---- details -----------------------------------------------------------------

function DetailsSection({ t, reload }: { t: TournamentView; reload: () => Promise<void> }) {
  const [title, setTitle] = useState(t.title);
  const [description, setDescription] = useState<Json | null>(t.description);
  const [streamUrl, setStreamUrl] = useState(t.streamUrl ?? '');
  const [startsAt, setStartsAt] = useState(toLocalInput(t.startsAt));
  const [cap, setCap] = useState(t.signupCap === null ? '' : String(t.signupCap));
  const [signupsCloseAt, setSignupsCloseAt] = useState(toLocalInput(t.signupsCloseAt));
  const [checkin, setCheckin] = useState(t.checkinEnabled);
  const [opensAt, setOpensAt] = useState(toLocalInput(t.checkinOpensAt));
  const [closesAt, setClosesAt] = useState(toLocalInput(t.checkinClosesAt));
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction(reload);
  const closed = t.status === 'finished' || t.status === 'cancelled';

  const save = async () => {
    const ok = await run(() =>
      tournamentUpdate({
        data: {
          id: t.id,
          title,
          description,
          streamUrl,
          startsAt: fromLocalInput(startsAt),
          signupCap: cap.trim() === '' ? null : Number(cap),
          signupsCloseAt: fromLocalInput(signupsCloseAt),
          checkinEnabled: checkin,
          checkinOpensAt: checkin ? fromLocalInput(opensAt) : null,
          checkinClosesAt: checkin ? fromLocalInput(closesAt) : null,
        },
      }),
    );
    if (ok) {
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    }
  };

  return (
    <section className="t-section">
      <h2>Page</h2>
      <BannerField t={t} reload={reload} />
      <div className="t-grid">
        <label className="t-field t-wide">
          <span>Title</span>
          <input
            className="t-input"
            value={title}
            maxLength={80}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label className="t-field">
          <span>Starts (your time)</span>
          <input
            className="t-input"
            type="datetime-local"
            value={startsAt}
            onChange={(e) => setStartsAt(e.target.value)}
          />
        </label>
        <label className="t-field">
          <span>Player cap (blank for none)</span>
          <input
            className="t-input"
            type="number"
            min={2}
            max={1024}
            value={cap}
            disabled={!['draft', 'signups', 'checkin'].includes(t.status)}
            onChange={(e) => setCap(e.target.value)}
          />
        </label>
        <label className="t-field">
          <span>Signups close (blank to leave open)</span>
          <input
            className="t-input"
            type="datetime-local"
            value={signupsCloseAt}
            onChange={(e) => setSignupsCloseAt(e.target.value)}
          />
        </label>
        <label className="t-field t-wide">
          <span>Stream link (optional)</span>
          <input
            className="t-input"
            placeholder="https://twitch.tv/…"
            value={streamUrl}
            onChange={(e) => setStreamUrl(e.target.value)}
          />
        </label>
        <label className="t-check t-wide">
          <input type="checkbox" checked={checkin} onChange={(e) => setCheckin(e.target.checked)} />
          <span>Check-in: players confirm they're here before the start; anyone who doesn't is dropped</span>
        </label>
        {checkin && (
          <>
            <label className="t-field">
              <span>Check-in opens</span>
              <input
                className="t-input"
                type="datetime-local"
                value={opensAt}
                onChange={(e) => setOpensAt(e.target.value)}
              />
            </label>
            <label className="t-field">
              <span>Check-in closes</span>
              <input
                className="t-input"
                type="datetime-local"
                value={closesAt}
                onChange={(e) => setClosesAt(e.target.value)}
              />
            </label>
          </>
        )}
      </div>
      <div className="t-field">
        <span>Description and rules</span>
        <RichEditor tournamentId={t.id} value={description} onChange={setDescription} />
      </div>
      <div className="t-actions">
        <button type="button" className="btn primary" disabled={busy || closed} onClick={() => void save()}>
          Save page
        </button>
        {saved && <span className="dim">Saved.</span>}
        {error && <p className="t-error">{error}</p>}
      </div>
    </section>
  );
}

function BannerField({ t, reload }: { t: TournamentView; reload: () => Promise<void> }) {
  const [progress, setProgress] = useState<number | null>(null);
  const { busy, error, run } = useAction(reload);

  const upload = (file: File) =>
    void run(async () => {
      setProgress(0);
      try {
        const { putUrl, path } = await tournamentImageUpload({
          data: { id: t.id, contentType: file.type, sizeBytes: file.size },
        });
        await putFile(putUrl, file, setProgress);
        await tournamentSetBanner({ data: { id: t.id, path } });
      } finally {
        setProgress(null);
      }
    });

  return (
    <div className="t-banner-field">
      {t.bannerUrl ? (
        <img className="t-banner" src={t.bannerUrl} alt="" />
      ) : (
        <div className="t-banner-empty">No banner</div>
      )}
      <div className="t-actions">
        <label className="btn">
          {progress === null
            ? t.bannerUrl
              ? 'Replace banner'
              : 'Upload banner'
            : `${Math.round(progress * 100)}%`}
          <input
            hidden
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            disabled={busy}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) upload(f);
            }}
          />
        </label>
        {t.bannerUrl && (
          <button
            type="button"
            className="linkish danger"
            disabled={busy}
            onClick={() => void run(() => tournamentSetBanner({ data: { id: t.id, path: null } }))}
          >
            Remove
          </button>
        )}
        <span className="hint">A wide image works best (about 3:1). Up to 5 MB.</span>
        {error && <p className="t-error">{error}</p>}
      </div>
    </div>
  );
}

// ---- stages --------------------------------------------------------------------

interface StageDraft {
  format: StageFormat;
  settings: StageSettings;
}

function StagesSection({ t, reload }: { t: TournamentView; reload: () => Promise<void> }) {
  const locked = !['draft', 'signups', 'checkin', 'seeding'].includes(t.status);
  const [stages, setStages] = useState<StageDraft[]>(() =>
    t.stages.map((s) => ({ format: s.format, settings: s.settings })),
  );
  const { busy, error, run } = useAction(reload);
  const update = (i: number, patch: Partial<StageDraft>) =>
    setStages((all) => all.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const setting = (i: number, patch: Partial<StageSettings>) =>
    setStages((all) => all.map((s, j) => (j === i ? { ...s, settings: { ...s.settings, ...patch } } : s)));
  const dirty =
    JSON.stringify(stages) !==
    JSON.stringify(t.stages.map((s) => ({ format: s.format, settings: s.settings })));

  return (
    <section className="t-section">
      <h2>Format</h2>
      <p className="hint">
        One stage, or up to four in a row: for example round-robin groups whose top players go on to a
        bracket.
        {locked && ' The format is fixed now the tournament has started.'}
      </p>
      {stages.map((s, i) => (
        <div className="t-stage" key={i}>
          <strong>Stage {i + 1}</strong>
          <label className="t-field">
            <span>Format</span>
            <select
              className="t-input"
              value={s.format}
              disabled={locked}
              onChange={(e) =>
                update(i, {
                  format: e.target.value as StageFormat,
                  settings: { bestOf: s.settings.bestOf ?? 1 },
                })
              }
            >
              {STAGE_FORMATS.map((f) => (
                <option key={f} value={f}>
                  {FORMAT_LABEL[f]}
                </option>
              ))}
            </select>
          </label>
          <label className="t-field">
            <span>Default best of</span>
            <select
              className="t-input"
              value={s.settings.bestOf ?? 1}
              disabled={locked}
              onChange={(e) => setting(i, { bestOf: Number(e.target.value) })}
            >
              {[1, 3, 5, 7].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          {s.format === 'single' && (
            <label className="t-check">
              <input
                type="checkbox"
                disabled={locked}
                checked={s.settings.thirdPlaceMatch === true}
                onChange={(e) => setting(i, { thirdPlaceMatch: e.target.checked })}
              />
              <span>3rd-place match</span>
            </label>
          )}
          {s.format === 'double' && (
            <label className="t-check">
              <input
                type="checkbox"
                disabled={locked}
                checked={s.settings.grandFinalReset !== false}
                onChange={(e) => setting(i, { grandFinalReset: e.target.checked })}
              />
              <span>Grand final reset</span>
            </label>
          )}
          {s.format === 'round_robin' && (
            <label className="t-field">
              <span>Groups</span>
              <input
                className="t-input t-num"
                type="number"
                min={1}
                max={32}
                disabled={locked}
                value={s.settings.groups ?? 1}
                onChange={(e) => setting(i, { groups: Math.max(1, Number(e.target.value) || 1) })}
              />
            </label>
          )}
          {s.format === 'swiss' && (
            <label className="t-field">
              <span>Rounds (blank: automatic)</span>
              <input
                className="t-input t-num"
                type="number"
                min={1}
                max={15}
                disabled={locked}
                value={s.settings.swissRounds ?? ''}
                onChange={(e) =>
                  setting(i, {
                    swissRounds: e.target.value === '' ? undefined : Math.max(1, Number(e.target.value)),
                  })
                }
              />
            </label>
          )}
          {i < stages.length - 1 && (
            <label className="t-field">
              <span>{s.format === 'round_robin' ? 'Advance per group' : 'Players advancing'}</span>
              <input
                className="t-input t-num"
                type="number"
                min={1}
                disabled={locked}
                value={s.settings.advance ?? ''}
                placeholder="half"
                onChange={(e) =>
                  setting(i, {
                    advance: e.target.value === '' ? undefined : Math.max(1, Number(e.target.value)),
                  })
                }
              />
            </label>
          )}
          {!locked && stages.length > 1 && (
            <button
              type="button"
              className="linkish danger"
              onClick={() => setStages((all) => all.filter((_, j) => j !== i))}
            >
              Remove stage
            </button>
          )}
        </div>
      ))}
      {!locked && (
        <div className="t-actions">
          {stages.length < 4 && (
            <button
              type="button"
              className="btn"
              onClick={() => setStages((all) => [...all, { format: 'single', settings: { bestOf: 1 } }])}
            >
              Add a stage
            </button>
          )}
          <button
            type="button"
            className="btn primary"
            disabled={busy || !dirty}
            onClick={() => void run(() => tournamentSetStages({ data: { id: t.id, stages } }))}
          >
            Save format
          </button>
          {error && <p className="t-error">{error}</p>}
        </div>
      )}
    </section>
  );
}

// ---- players and seeding ----------------------------------------------------------

function PlayersSection({ t, reload }: { t: TournamentView; reload: () => Promise<void> }) {
  const { busy, error, run } = useAction(reload);
  const [steamId, setSteamId] = useState('');
  const seedingStage = t.stages.find((s) => s.status === 'seeding');
  const seedingFirst = t.status === 'seeding';
  const canAdd = ['signups', 'checkin', 'seeding'].includes(t.status);

  const names = new Map(t.entries.map((e) => [e.player.id, e.player.name]));
  const initialOrder = seedingFirst
    ? t.entries
        .filter((e) => e.status === 'registered')
        .sort((a, b) => (a.seed ?? 1e9) - (b.seed ?? 1e9))
        .map((e) => e.player.id)
    : (seedingStage?.seeds ?? []);
  const [order, setOrder] = useState<string[]>(initialOrder);
  // A saved order (or a new stage's) replaces the one being edited.
  const [savedKey, setSavedKey] = useState(initialOrder.join(','));
  if (savedKey !== initialOrder.join(',')) {
    setSavedKey(initialOrder.join(','));
    setOrder(initialOrder);
  }
  const orderDirty = order.join(',') !== initialOrder.join(',');

  const moveSeed = (i: number, to: number) =>
    setOrder((o) => {
      if (to < 0 || to >= o.length) return o;
      const next = [...o];
      const [p] = next.splice(i, 1);
      next.splice(to, 0, p);
      return next;
    });

  return (
    <section className="t-section">
      <h2>Players</h2>
      {(seedingFirst || seedingStage) && order.length > 0 && (
        <div className="t-seeding">
          <h3>Seeding{seedingStage && !seedingFirst ? ` for stage ${seedingStage.stageNo}` : ''}</h3>
          <p className="hint">
            {seedingFirst
              ? 'Ordered by rating to start with (unrated players last). Top seed first; move players as you like.'
              : 'Ordered by how players finished the last stage, with groups kept apart. Move players as you like.'}
          </p>
          <ol className="t-seed-list">
            {order.map((p, i) => (
              <li key={p}>
                <span className="t-seed-no">{i + 1}</span>
                <span className="t-seed-name">{names.get(p) ?? p}</span>
                <button
                  type="button"
                  className="re-btn"
                  aria-label="Up"
                  disabled={i === 0}
                  onClick={() => moveSeed(i, i - 1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="re-btn"
                  aria-label="Down"
                  disabled={i === order.length - 1}
                  onClick={() => moveSeed(i, i + 1)}
                >
                  ↓
                </button>
                <input
                  className="t-input t-num"
                  type="number"
                  min={1}
                  max={order.length}
                  title="Move to seed"
                  value={i + 1}
                  onChange={(e) => moveSeed(i, Number(e.target.value) - 1)}
                />
              </li>
            ))}
          </ol>
          <div className="t-actions">
            <button
              type="button"
              className="btn primary"
              disabled={busy || !orderDirty}
              onClick={() => void run(() => tournamentSetSeeds({ data: { id: t.id, order } }))}
            >
              Save seeding
            </button>
            {orderDirty && (
              <button type="button" className="linkish" onClick={() => setOrder(initialOrder)}>
                Undo changes
              </button>
            )}
          </div>
        </div>
      )}

      {t.entries.length === 0 ? (
        <p className="hint">Nobody has signed up yet.</p>
      ) : (
        <table className="lb-table t-entries">
          <thead>
            <tr>
              <th>Player</th>
              <th>Status</th>
              {t.checkinEnabled && <th>Checked in</th>}
              <th>Discord</th>
              <th>Timezone</th>
              <th>Signed up</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {t.entries.map((e) => (
              <tr key={e.player.id} data-out={!['registered', 'waitlisted'].includes(e.status) || undefined}>
                <td>
                  <Link to="/ladder/player/$steamId" params={{ steamId: e.player.steamId }}>
                    {e.player.name}
                  </Link>
                </td>
                <td>{ENTRY_LABEL[e.status]}</td>
                {t.checkinEnabled && <td>{e.checkedIn ? '✓' : ''}</td>}
                <td>{e.discordHandle}</td>
                <td className="dim">{e.timezone?.replace(/_/g, ' ')}</td>
                <td className="dim">{formatWhen(e.signedUpAt)}</td>
                <td>
                  {['registered', 'waitlisted'].includes(e.status) &&
                    t.status !== 'finished' &&
                    t.status !== 'cancelled' && (
                      <button
                        type="button"
                        className="linkish danger"
                        disabled={busy}
                        onClick={() => {
                          const what =
                            t.status === 'active'
                              ? `Remove ${e.player.name}? Their open matches become forfeit wins for their opponents.`
                              : `Remove ${e.player.name} from the tournament?`;
                          if (window.confirm(what)) {
                            void run(() =>
                              tournamentRemovePlayer({ data: { id: t.id, playerId: e.player.id } }),
                            );
                          }
                        }}
                      >
                        Remove
                      </button>
                    )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {canAdd && (
        <form
          className="t-actions"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => tournamentAddPlayer({ data: { id: t.id, steamId: steamId.trim() } })).then(
              (ok) => ok && setSteamId(''),
            );
          }}
        >
          <input
            className="t-input"
            placeholder="Add a player by Steam ID (17 digits)"
            value={steamId}
            onChange={(e) => setSteamId(e.target.value)}
          />
          <button type="submit" className="btn" disabled={busy || !/^\d{17}$/.test(steamId.trim())}>
            Add player
          </button>
          <span className="hint">
            They must have signed in to the site once. Added players skip the cap and check-in.
          </span>
        </form>
      )}
      {error && <p className="t-error">{error}</p>}
    </section>
  );
}

// ---- rounds: best-of, deadline, maps ---------------------------------------------------

interface MapChoice {
  value: string; // 'o:<name>' or 'v:<versionId>'
  label: string;
}

function RoundsSection({ t, reload }: { t: TournamentView; reload: () => Promise<void> }) {
  const [choices, setChoices] = useState<MapChoice[] | null>(null);
  useEffect(() => {
    void Promise.all([officialMaps().catch(() => []), mapLibrary().catch((): LibraryMap[] => [])]).then(
      ([official, library]) =>
        setChoices([
          ...official.map((n) => ({ value: `o:${n}`, label: n })),
          ...library
            .filter((m) => !m.hidden)
            .map((m) => ({
              value: `v:${m.versions[0].id}`,
              label: `${m.name} (library, v${m.versions[0].version})`,
            })),
        ]),
    );
  }, []);

  if (t.status === 'finished' || t.status === 'cancelled') return null;

  // How many players each stage will have, for working out its rounds.
  const registered = t.entries.filter((e) => e.status === 'registered').length;
  const playersFor = (s: StageView, i: number): number => {
    if (s.seeds) return s.seeds.length;
    if (i === 0)
      return Math.max(
        2,
        t.status === 'draft' || t.status === 'signups' ? Math.max(registered, t.signupCap ?? 0) : registered,
      );
    const prev = t.stages[i - 1];
    const prevPlayers = playersFor(prev, i - 1);
    const groups = prev.format === 'round_robin' ? (prev.settings.groups ?? 1) : 1;
    const per = prev.settings.advance ?? Math.max(2, Math.ceil(prevPlayers / groups / 2));
    return Math.max(2, Math.min(prevPlayers, per * groups));
  };

  return (
    <section className="t-section">
      <h2>Rounds</h2>
      <p className="hint">
        Every round needs a best-of and one map per game before its stage can start. Deadlines are optional
        and can change at any time. Rounds are worked out from the number of players, so check them again once
        signups close.
      </p>
      {t.stages.map((s, i) => (
        <StageRounds
          key={s.id}
          t={t}
          stage={s}
          players={playersFor(s, i)}
          multi={t.stages.length > 1}
          choices={choices}
          reload={reload}
        />
      ))}
    </section>
  );
}

function StageRounds({
  t,
  stage,
  players,
  multi,
  choices,
  reload,
}: {
  t: TournamentView;
  stage: StageView;
  players: number;
  multi: boolean;
  choices: MapChoice[] | null;
  reload: () => Promise<void>;
}) {
  const slots = players >= 2 ? stageRounds(stage.format, stage.settings, players) : [];
  const started = stage.status === 'active' || stage.status === 'complete';
  const countBySide = (side: string) => Math.max(...slots.filter((s) => s.side === side).map((s) => s.round));
  const missing = slots.filter((slot) => {
    const r = stage.rounds.find((x) => x.side === slot.side && x.round === slot.round);
    return !r || r.maps.length !== r.bestOf;
  }).length;

  return (
    <details className="dispute t-stage-rounds" open={!started}>
      <summary className="fold-head">
        <strong>
          {multi ? `Stage ${stage.stageNo}: ` : ''}
          {FORMAT_LABEL[stage.format]}
        </strong>
        <span className="dim">
          {players} players · {slots.length} rounds
          {missing > 0 ? ` · ${missing} to set up` : ' · all set'}
        </span>
      </summary>
      {slots.map((slot) => (
        <RoundRow
          key={`${slot.side}:${slot.round}`}
          t={t}
          stage={stage}
          label={roundLabel(stage.format, slot.side, slot.round, countBySide(slot.side))}
          slot={slot}
          existing={stage.rounds.find((r) => r.side === slot.side && r.round === slot.round) ?? null}
          started={started}
          choices={choices}
          reload={reload}
        />
      ))}
    </details>
  );
}

function RoundRow({
  t,
  stage,
  label,
  slot,
  existing,
  started,
  choices,
  reload,
}: {
  t: TournamentView;
  stage: StageView;
  label: string;
  slot: { side: string; round: number };
  existing: RoundView | null;
  started: boolean;
  choices: MapChoice[] | null;
  reload: () => Promise<void>;
}) {
  const initialMaps = (existing?.maps ?? []).map((m) =>
    m.mapVersionId ? `v:${m.mapVersionId}` : `o:${m.officialMap}`,
  );
  const [bestOf, setBestOf] = useState(existing?.bestOf ?? stage.settings.bestOf ?? 1);
  const [maps, setMaps] = useState<string[]>(initialMaps);
  const [deadline, setDeadline] = useState(toLocalInput(existing?.deadline ?? null));
  const { busy, error, run } = useAction(reload);
  const ready = maps.length >= bestOf && maps.slice(0, bestOf).every(Boolean);
  const dirty =
    !existing ||
    bestOf !== existing.bestOf ||
    deadline !== toLocalInput(existing.deadline) ||
    maps.slice(0, bestOf).join('|') !== initialMaps.join('|');

  // A saved map that isn't offered any more (a hidden library map) still shows.
  const options = [...(choices ?? [])];
  for (const v of maps) {
    if (v && !options.some((o) => o.value === v)) {
      const saved = existing?.maps.find(
        (m) => (m.mapVersionId ? `v:${m.mapVersionId}` : `o:${m.officialMap}`) === v,
      );
      options.push({ value: v, label: saved?.mapName ?? 'Saved map' });
    }
  }

  const save = () =>
    void run(() =>
      tournamentSetRound({
        data: {
          id: t.id,
          stageId: stage.id,
          round: {
            side: slot.side,
            round: slot.round,
            bestOf,
            deadline: fromLocalInput(deadline),
            maps: maps
              .slice(0, bestOf)
              .map((v) =>
                v.startsWith('v:')
                  ? { officialMap: null, mapVersionId: v.slice(2) }
                  : { officialMap: v.slice(2), mapVersionId: null },
              ),
          },
        },
      }),
    );

  return (
    <div
      className="t-round-row"
      data-unset={!existing || existing.maps.length !== existing.bestOf || undefined}
    >
      <strong className="t-round-name">{label}</strong>
      <label className="t-field">
        <span>Best of</span>
        <select
          className="t-input"
          value={bestOf}
          disabled={started}
          onChange={(e) => setBestOf(Number(e.target.value))}
        >
          {[1, 3, 5, 7, 9].map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </label>
      <label className="t-field">
        <span>Deadline (your time)</span>
        <input
          className="t-input"
          type="datetime-local"
          value={deadline}
          onChange={(e) => setDeadline(e.target.value)}
        />
      </label>
      <div className="t-round-maps">
        {Array.from({ length: bestOf }, (_, g) => (
          <label className="t-field" key={g}>
            <span>Game {g + 1}</span>
            <select
              className="t-input"
              value={maps[g] ?? ''}
              disabled={started || choices === null}
              onChange={(e) =>
                setMaps((m) => {
                  const next = [...m];
                  next[g] = e.target.value;
                  return next;
                })
              }
            >
              <option value="">Choose a map…</option>
              {options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      <div className="t-actions">
        <button type="button" className="btn" disabled={busy || !ready || !dirty} onClick={save}>
          Save round
        </button>
        {error && <p className="t-error">{error}</p>}
      </div>
    </div>
  );
}
