// One tournament match: who plays whom, on which maps, by when; the agreed
// time and the offers that led to it; the result, game by game, with
// replays; and the thread where the two players (and the director) talk.

import { useCallback, useEffect, useState } from 'react';
import { Link, createFileRoute } from '@tanstack/react-router';
import { loadMe } from '../lib/auth';
import { signInHref } from '../lib/return-to';
import { winsNeeded } from '../lib/tournament/lifecycle';
import {
  FORMAT_LABEL,
  MATCH_STATE_LABEL,
  formatBytes,
  formatIn,
  formatWhen,
  fromLocalInput,
  fromNow,
  isPast,
  roundLabel,
} from '../lib/tournament/labels';
import { errorText, putFile } from '../lib/tournament/upload';
import { FACTIONS } from '../lib/mm';
import {
  tournamentAcceptTime,
  tournamentConfirm,
  tournamentDecide,
  tournamentDeleteMessage,
  tournamentDispute,
  tournamentMatch,
  tournamentPost,
  tournamentPreviewDecision,
  tournamentPropose,
  tournamentReplayDone,
  tournamentReplayStart,
  tournamentReport,
  tournamentWithdrawTimes,
} from '../server/tournament-fns';
import { DecisionConfirm, DirectorActions } from '../components/tournament/DirectorPanel';
import type { Me } from '../lib/ladder-types';
import type { DecisionPreview, MatchPageView, MatchPlayerView } from '../lib/tournament/views';

export const Route = createFileRoute('/tournaments_/$slug_/match/$matchId')({
  ssr: false,
  head: () => ({
    meta: [{ title: 'Tournament match — SanctuaryDB' }, { name: 'robots', content: 'noindex' }],
  }),
  component: MatchPage,
});

const REPLAY_MAX = 30 * 1024 * 1024;

function useRunner(after: () => Promise<unknown>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>): Promise<boolean> => {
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
  };
  return { busy, error, run };
}

function MatchPage() {
  const { matchId } = Route.useParams();
  const [page, setPage] = useState<MatchPageView | null | undefined>(undefined);
  const [me, setMe] = useState<Me | null>(null);
  const reload = useCallback(
    () =>
      tournamentMatch({ data: { matchId } })
        .then(setPage)
        .catch(() => setPage(null)),
    [matchId],
  );
  useEffect(() => {
    void loadMe().then(setMe);
    void reload();
  }, [reload]);

  if (page === undefined) return <main className="t-page" />;
  if (!page) {
    return (
      <main className="profile">
        <p className="empty">
          No match here. <Link to="/tournaments">All tournaments</Link>
        </p>
      </main>
    );
  }

  const m = page.match;
  const round = roundLabel(page.stage.format, m.side, m.round, page.roundsInSide);
  const nameOf = (id: string | null) => (id === m.a?.id ? m.a?.name : id === m.b?.id ? m.b?.name : 'Nobody');
  const openOffer = page.proposals.find((p) => p.status === 'open');
  const schedule = (page.me.canSchedule || (page.proposals.length > 0 && m.state === 'ready')) && (
    <ScheduleSection page={page} reload={reload} />
  );
  const schedulingFirst = m.state === 'ready' && !m.scheduledAt;

  return (
    <main className="t-page t-match">
      <Link to="/tournaments/$slug" params={{ slug: page.tournament.slug }} className="linkish back">
        ← {page.tournament.title}
      </Link>
      <header className="t-match-head">
        <p className="dim">
          {page.stage.stages > 1 && `Stage ${page.stage.stageNo} · `}
          {FORMAT_LABEL[page.stage.format]} · {m.group !== null && `Group ${m.group} · `}
          {round} · best of {page.bestOf}
        </p>
        <div className="t-versus">
          <PlayerCard p={page.a} won={m.state === 'final' && m.winnerId === m.a?.id} />
          <div className="t-score">
            {m.state === 'final' ? (
              <strong>
                {m.aGames + m.bGames > 0 ? `${m.aGames}–${m.bGames}` : m.winnerId ? 'W/O' : 'DQ'}
              </strong>
            ) : (
              <span className="dim">vs</span>
            )}
            <span className={`t-state t-state-${m.state}`}>{MATCH_STATE_LABEL[m.state]}</span>
          </div>
          <PlayerCard p={page.b} won={m.state === 'final' && m.winnerId === m.b?.id} right />
        </div>
        <p className="t-when">
          {m.scheduledAt ? (
            <>
              Agreed time: <strong>{formatWhen(m.scheduledAt)}</strong> ({fromNow(m.scheduledAt)})
            </>
          ) : (
            m.state === 'ready' && (
              <span className="dim">
                {openOffer
                  ? `${nameOf(openOffer.proposerId)} has offered times: see below.`
                  : 'No time agreed yet.'}
              </span>
            )
          )}
          {m.deadline && m.state !== 'final' && (
            <span className={isPast(m.deadline) ? 't-overdue' : 'dim'}>
              {' '}
              · Deadline {formatWhen(m.deadline)} ({fromNow(m.deadline)})
            </span>
          )}
        </p>
        {!me && m.state === 'ready' && (
          <p className="hint">
            Playing this match? <a href={signInHref()}>Sign in</a> to arrange it and report the result.
          </p>
        )}
      </header>

      <section className="t-section">
        <h2>Maps</h2>
        <ol className="t-maplist">
          {page.maps.map((x) => (
            <li key={x.gameNo}>
              <span className="dim">Game {x.gameNo}:</span> {x.mapName ?? 'Map'}
              {x.mapVersionId && (
                <>
                  {' '}
                  <a className="linkish" href={`/api/tournament-maps/${x.mapVersionId}`}>
                    Download
                  </a>
                </>
              )}
            </li>
          ))}
        </ol>
        {page.maps.length > winsNeeded(page.bestOf) && (
          <p className="hint">Play the maps in order and stop when someone has won the series.</p>
        )}
      </section>

      {/* Before it's played, agreeing a time is the next step. */}
      {schedulingFirst && schedule}
      <ResultSection page={page} reload={reload} nameOf={nameOf} />
      {(page.me.canDecide || page.me.canExtend) && (
        <section className="t-section">
          <h2>Director</h2>
          <p className="hint">
            Decide the match without a game, or give the players more time. To set a played result, use “Enter
            {m.state === 'final' ? ' a different' : ' the'} result” above.
          </p>
          <DirectorActions
            matchId={m.id}
            a={m.a}
            b={m.b}
            played={m.state !== 'ready'}
            canDecide={page.me.canDecide}
            canExtend={page.me.canExtend}
            deadline={m.deadline}
            extended={page.extended}
            after={reload}
          />
        </section>
      )}
      {!schedulingFirst && schedule}
      {page.me.canTalk && <Thread page={page} me={me} reload={reload} />}
    </main>
  );
}

function PlayerCard({ p, won, right }: { p: MatchPlayerView | null; won: boolean; right?: boolean }) {
  if (!p) return <div className={`t-player${right ? ' right' : ''} dim`}>To be decided</div>;
  const theirTime = p.timezone ? formatIn(new Date().toISOString(), p.timezone) : null;
  return (
    <div className={`t-player${right ? ' right' : ''}${won ? ' won' : ''}`}>
      <Link to="/ladder/player/$steamId" params={{ steamId: p.steamId }} className="t-player-name">
        {p.avatarUrl && <img src={p.avatarUrl} alt="" width={36} height={36} />}
        <span>{p.name}</span>
      </Link>
      {p.discordHandle && <span className="dim">Discord: {p.discordHandle}</span>}
      {p.timezone && (
        <span className="dim">
          {p.timezone.replace(/_/g, ' ')} · now {theirTime}
        </span>
      )}
    </div>
  );
}

// ---- result ----------------------------------------------------------------------

function ResultSection({
  page,
  reload,
  nameOf,
}: {
  page: MatchPageView;
  reload: () => Promise<void>;
  nameOf: (id: string | null) => string | undefined;
}) {
  const m = page.match;
  const [editing, setEditing] = useState(false);
  const { busy, error, run } = useRunner(reload);
  const reported = m.state === 'reported' || m.state === 'disputed';
  const showGames = page.games.length > 0 && (reported || m.state === 'final');

  if (m.state === 'bye') return <p className="t-section hint">A bye: {nameOf(m.winnerId)} goes through.</p>;
  if (m.state === 'forfeit') {
    return (
      <p className="t-section hint">
        {m.winnerId ? `${nameOf(m.winnerId)} wins by forfeit.` : 'Both players are out; nobody goes through.'}
      </p>
    );
  }

  return (
    <section className="t-section">
      <h2>Result</h2>
      {showGames && (
        <>
          {reported && (
            <p>
              {nameOf(page.reportedBy)} reported{' '}
              {m.state === 'disputed' ? (
                <strong>this result, which was disputed.</strong>
              ) : (
                <>
                  this result
                  {page.autoConfirmAt && (
                    <span className="dim"> · it stands automatically {fromNow(page.autoConfirmAt)}</span>
                  )}
                </>
              )}
            </p>
          )}
          <GamesTable page={page} reload={reload} nameOf={nameOf} />
          {m.state === 'final' && page.decidedBy !== 'players' && page.decidedBy !== null && (
            <p className="hint">
              {page.decidedBy === 'auto' ? 'Confirmed automatically after 24 hours.' : 'Set by the director.'}
            </p>
          )}
        </>
      )}
      {m.state === 'final' && page.games.length === 0 && (
        <p>
          {m.winnerId
            ? `${nameOf(m.winnerId)} wins by walkover.`
            : 'Both players were disqualified; nobody goes through.'}{' '}
          <span className="dim">Set by the director.</span>
        </p>
      )}
      {(page.me.canConfirm || page.me.canDispute) && (
        <div className="t-actions">
          {page.me.canConfirm && (
            <button
              type="button"
              className="btn primary"
              disabled={busy}
              onClick={() => void run(() => tournamentConfirm({ data: { matchId: m.id } }))}
            >
              Confirm result
            </button>
          )}
          {page.me.canDispute && (
            <button
              type="button"
              className="btn danger"
              disabled={busy}
              onClick={() => {
                const reason = window.prompt(
                  'What’s wrong with the report? (This goes in the match thread.)',
                );
                if (reason !== null) void run(() => tournamentDispute({ data: { matchId: m.id, reason } }));
              }}
            >
              Dispute
            </button>
          )}
        </div>
      )}
      {(page.me.canReport || (page.me.canDecide && m.state === 'final')) &&
        !editing &&
        (m.state === 'ready' ? (
          <button type="button" className="btn primary" onClick={() => setEditing(true)}>
            {page.me.side ? 'Report the result' : 'Enter the result'}
          </button>
        ) : (
          <button type="button" className="linkish" onClick={() => setEditing(true)}>
            {page.me.side ? 'Report a different result' : 'Enter a different result'}
          </button>
        ))}
      {editing && (
        <ReportForm
          page={page}
          onDone={async () => {
            setEditing(false);
            await reload();
          }}
          onCancel={() => setEditing(false)}
        />
      )}
      {m.state === 'pending' && <p className="hint">This match opens when both players are known.</p>}
      {error && <p className="t-error">{error}</p>}
    </section>
  );
}

function GamesTable({
  page,
  reload,
  nameOf,
}: {
  page: MatchPageView;
  reload: () => Promise<void>;
  nameOf: (id: string | null) => string | undefined;
}) {
  return (
    <table className="lb-table t-games">
      <thead>
        <tr>
          <th>Game</th>
          <th>Map</th>
          <th>Winner</th>
          <th>Factions</th>
          <th>Replay</th>
        </tr>
      </thead>
      <tbody>
        {page.games.map((g) => (
          <tr key={g.gameNo}>
            <td>{g.gameNo}</td>
            <td>{page.maps.find((x) => x.gameNo === g.gameNo)?.mapName ?? ''}</td>
            <td className="t-won">{nameOf(g.winnerId)}</td>
            <td className="dim">
              {g.aFaction || g.bFaction ? `${g.aFaction ?? '?'} vs ${g.bFaction ?? '?'}` : ''}
            </td>
            <td>
              {g.replay?.status === 'ready' ? (
                <a href={`/api/tournament-replays/${page.match.id}/${g.gameNo}`}>
                  Download{g.replay.sizeBytes ? ` (${formatBytes(g.replay.sizeBytes)})` : ''}
                </a>
              ) : null}
              {page.me.canUploadReplays && (
                <ReplayButton
                  matchId={page.match.id}
                  gameNo={g.gameNo}
                  replace={g.replay?.status === 'ready'}
                  onDone={reload}
                />
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

async function uploadReplay(matchId: string, gameNo: number, file: File, onProgress: (p: number) => void) {
  if (!/\.sanreplay$/i.test(file.name)) throw new Error('Replays are .sanreplay files.');
  if (file.size > REPLAY_MAX) throw new Error('Replays can be at most 30 MB.');
  const { putUrl } = await tournamentReplayStart({ data: { matchId, gameNo, sizeBytes: file.size } });
  await putFile(putUrl, file, onProgress);
  await tournamentReplayDone({ data: { matchId, gameNo, fileName: file.name } });
}

function ReplayButton({
  matchId,
  gameNo,
  replace,
  onDone,
}: {
  matchId: string;
  gameNo: number;
  replace: boolean;
  onDone: () => Promise<void>;
}) {
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <label className="linkish t-replay-add">
        {progress !== null ? ` ${Math.round(progress * 100)}%` : replace ? ' Replace' : 'Add replay'}
        <input
          hidden
          type="file"
          accept=".sanreplay"
          disabled={progress !== null}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f) return;
            setError(null);
            setProgress(0);
            uploadReplay(matchId, gameNo, f, setProgress)
              .then(onDone)
              .catch((err) => setError(errorText(err)))
              .finally(() => setProgress(null));
          }}
        />
      </label>
      {error && <span className="t-error">{error}</span>}
    </>
  );
}

interface DraftGame {
  winner: 'a' | 'b' | '';
  aFaction: string;
  bFaction: string;
  replay: File | null;
}

function ReportForm({
  page,
  onDone,
  onCancel,
}: {
  page: MatchPageView;
  onDone: () => Promise<void>;
  onCancel: () => void;
}) {
  const m = page.match;
  const need = winsNeeded(page.bestOf);
  const [games, setGames] = useState<DraftGame[]>(() =>
    page.games.length
      ? page.games.map((g) => ({
          winner: g.winnerId === m.a?.id ? 'a' : 'b',
          aFaction: g.aFaction ?? '',
          bFaction: g.bFaction ?? '',
          replay: null,
        }))
      : [{ winner: '', aFaction: '', bFaction: '', replay: null }],
  );
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nudge, setNudge] = useState<string | null>(null); // missing replays, asked once
  const [override, setOverride] = useState<DecisionPreview | null>(null); // a director's, to confirm

  // Keep exactly as many rows as the series needs: a row appears for the
  // next game until someone has the wins, and rows after that go.
  const tally = (list: DraftGame[]) => {
    let a = 0;
    let b = 0;
    for (const g of list) {
      if (g.winner === 'a') a++;
      if (g.winner === 'b') b++;
    }
    return { a, b };
  };
  const setGame = (i: number, patch: Partial<DraftGame>) => {
    // A changed result needs a fresh preview (and a fresh look at replays).
    setOverride(null);
    setNudge(null);
    setGames((list) => {
      // A faction picked for one game carries to later games still blank:
      // players usually stick with one.
      const next = list.map((g, j) => {
        if (j === i) return { ...g, ...patch };
        if (j < i) return g;
        return {
          ...g,
          aFaction: patch.aFaction && !g.aFaction ? patch.aFaction : g.aFaction,
          bFaction: patch.bFaction && !g.bFaction ? patch.bFaction : g.bFaction,
        };
      });
      const trimmed: DraftGame[] = [];
      for (const g of next) {
        trimmed.push(g);
        const t = tally(trimmed);
        if (t.a >= need || t.b >= need) break;
      }
      const t = tally(trimmed);
      const last = trimmed.at(-1)!;
      if (t.a < need && t.b < need && last.winner !== '' && trimmed.length < page.bestOf) {
        trimmed.push({ winner: '', aFaction: last.aFaction, bFaction: last.bFaction, replay: null });
      }
      return trimmed;
    });
  };

  const score = tally(games);
  const complete = score.a >= need || score.b >= need;

  const series = () =>
    games.map((g) => ({
      winner: g.winner as 'a' | 'b',
      aFaction: g.aFaction || null,
      bFaction: g.bFaction || null,
    }));

  // Sends the result, then uploads whatever replays were attached.
  const send = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      setStatus('Reporting…');
      await fn();
      for (const [i, g] of games.entries()) {
        if (!g.replay) continue;
        await uploadReplay(m.id, i + 1, g.replay, (p) =>
          setStatus(`Uploading replay ${i + 1}: ${Math.round(p * 100)}%`),
        );
      }
      await onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
      setStatus(null);
    }
  };

  const submit = async (replaysChecked = false) => {
    const missing = games.filter((g) => !g.replay).length;
    const hadReplays = page.games.filter((g) => g.replay?.status === 'ready').length;
    // Players are nudged for replays (once); a director entering a result
    // usually has none.
    if (!replaysChecked && missing > 0 && hadReplays === 0 && page.me.side) {
      setNudge(
        missing === games.length
          ? 'No replays attached. Replays help settle disputes and let others watch the games.'
          : `${missing} game${missing === 1 ? ' has' : 's have'} no replay attached.`,
      );
      return;
    }
    setNudge(null);
    if (m.state === 'final') {
      // A director's override: previewed, since it can undo later matches.
      setBusy(true);
      setError(null);
      try {
        setOverride(
          await tournamentPreviewDecision({
            data: { matchId: m.id, decision: { kind: 'series', games: series() } },
          }),
        );
      } catch (e) {
        setError(errorText(e));
      } finally {
        setBusy(false);
      }
      return;
    }
    await send(() => tournamentReport({ data: { matchId: m.id, games: series() } }));
  };

  return (
    <form
      className="t-report"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <p className="hint">
        One row per game played, in order. The score is worked out from the games: first to {need}.
      </p>
      {games.map((g, i) => (
        <div className="t-report-game" key={i}>
          <strong>Game {i + 1}</strong>
          <span className="dim">{page.maps.find((x) => x.gameNo === i + 1)?.mapName}</span>
          <div className="chips" role="group" aria-label={`Game ${i + 1} winner`}>
            {(['a', 'b'] as const).map((s) => (
              <button
                key={s}
                type="button"
                className="chip"
                aria-pressed={g.winner === s}
                onClick={() => setGame(i, { winner: s })}
              >
                {(s === 'a' ? m.a : m.b)?.name} won
              </button>
            ))}
          </div>
          <label className="t-field">
            <span>{m.a?.name}'s faction</span>
            <select
              className="t-input"
              value={g.aFaction}
              onChange={(e) => setGame(i, { aFaction: e.target.value })}
            >
              <option value="">—</option>
              {FACTIONS.map((f) => (
                <option key={f}>{f}</option>
              ))}
            </select>
          </label>
          <label className="t-field">
            <span>{m.b?.name}'s faction</span>
            <select
              className="t-input"
              value={g.bFaction}
              onChange={(e) => setGame(i, { bFaction: e.target.value })}
            >
              <option value="">—</option>
              {FACTIONS.map((f) => (
                <option key={f}>{f}</option>
              ))}
            </select>
          </label>
          <label className="btn t-file">
            {g.replay ? g.replay.name : 'Attach replay'}
            <input
              hidden
              type="file"
              accept=".sanreplay"
              onChange={(e) => setGame(i, { replay: e.target.files?.[0] ?? null })}
            />
          </label>
        </div>
      ))}
      {override ? (
        <DecisionConfirm
          decision={{ kind: 'series', games: series() }}
          preview={override}
          a={m.a}
          b={m.b}
          busy={busy}
          onCancel={() => setOverride(null)}
          onConfirm={() =>
            void send(() =>
              tournamentDecide({ data: { matchId: m.id, decision: { kind: 'series', games: series() } } }),
            )
          }
        />
      ) : nudge ? (
        <div className="t-nudge">
          <p>
            {nudge} <span className="dim">You can add them later, too.</span>
          </p>
          <div className="t-actions">
            <button type="button" className="btn primary" disabled={busy} onClick={() => void submit(true)}>
              Report without {games.some((g) => g.replay) ? 'the rest' : 'replays'}
            </button>
            <button type="button" className="linkish" onClick={() => setNudge(null)}>
              Attach replays first
            </button>
          </div>
        </div>
      ) : (
        <div className="t-actions">
          <button type="submit" className="btn primary" disabled={busy || !complete}>
            {page.me.side ? 'Report' : 'Save'} {score.a}–{score.b}
          </button>
          <button type="button" className="linkish" onClick={onCancel}>
            Cancel
          </button>
        </div>
      )}
      {(status || error) && (
        <div className="t-actions">
          {status && <span className="dim">{status}</span>}
          {error && <p className="t-error">{error}</p>}
        </div>
      )}
    </form>
  );
}

// ---- scheduling ----------------------------------------------------------------------

function ScheduleSection({ page, reload }: { page: MatchPageView; reload: () => Promise<void> }) {
  const { busy, error, run } = useRunner(reload);
  const [slots, setSlots] = useState<string[]>(['']);
  const [proposing, setProposing] = useState(false);
  const open = page.proposals.find((p) => p.status === 'open');
  const mine = open && open.proposerId === (page.me.side === 'a' ? page.a?.id : page.b?.id);
  const opponent = page.me.side === 'a' ? page.b : page.a;
  const proposerName = (id: string) => (id === page.a?.id ? page.a.name : page.b?.name);

  return (
    <section className="t-section">
      <h2>Arrange a time</h2>
      <p className="hint">
        Times show in your own timezone{opponent?.timezone ? `, and in ${opponent.name}'s` : ''}.
      </p>
      {open && (
        <div className="t-offer">
          <p>
            {mine ? 'You offered' : `${proposerName(open.proposerId)} offered`} these times
            {mine ? '; waiting for an answer.' : ':'}
          </p>
          <ul>
            {open.slots.map((s) => (
              <li key={s}>
                <strong>{formatWhen(s)}</strong>{' '}
                <span className="dim">
                  ({fromNow(s)}
                  {opponent?.timezone && `; ${formatIn(s, opponent.timezone)} for ${opponent.name}`})
                </span>{' '}
                {!mine && page.me.canSchedule && (
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() =>
                      void run(() => tournamentAcceptTime({ data: { proposalId: open.id, slot: s } }))
                    }
                  >
                    Accept
                  </button>
                )}
              </li>
            ))}
          </ul>
          {mine && (
            <button
              type="button"
              className="linkish"
              disabled={busy}
              onClick={() => void run(() => tournamentWithdrawTimes({ data: { proposalId: open.id } }))}
            >
              Take back this offer
            </button>
          )}
        </div>
      )}
      {page.me.canSchedule &&
        (proposing ? (
          <form
            className="t-propose"
            onSubmit={(e) => {
              e.preventDefault();
              const iso = slots.map(fromLocalInput).filter((x): x is string => x !== null);
              void run(() => tournamentPropose({ data: { matchId: page.match.id, slots: iso } })).then(
                (ok) => {
                  if (ok) {
                    setProposing(false);
                    setSlots(['']);
                  }
                },
              );
            }}
          >
            {slots.map((v, i) => (
              <div className="t-actions" key={i}>
                <input
                  className="t-input"
                  type="datetime-local"
                  value={v}
                  onChange={(e) => setSlots((all) => all.map((x, j) => (j === i ? e.target.value : x)))}
                />
                {v && opponent?.timezone && fromLocalInput(v) && (
                  <span className="dim">
                    {formatIn(fromLocalInput(v)!, opponent.timezone)} for {opponent.name}
                  </span>
                )}
                {slots.length > 1 && (
                  <button
                    type="button"
                    className="linkish"
                    onClick={() => setSlots((all) => all.filter((_, j) => j !== i))}
                  >
                    Remove
                  </button>
                )}
              </div>
            ))}
            <div className="t-actions">
              {slots.length < 5 && (
                <button type="button" className="btn" onClick={() => setSlots((all) => [...all, ''])}>
                  Another time
                </button>
              )}
              <button type="submit" className="btn primary" disabled={busy || !slots.some((s) => s)}>
                {open && !mine ? 'Suggest these instead' : 'Offer these times'}
              </button>
              <button type="button" className="linkish" onClick={() => setProposing(false)}>
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <button type="button" className="btn" onClick={() => setProposing(true)}>
            {page.match.scheduledAt
              ? 'Suggest a new time'
              : open && !mine
                ? 'Suggest other times'
                : 'Offer times'}
          </button>
        ))}
      {error && <p className="t-error">{error}</p>}
    </section>
  );
}

// ---- thread ------------------------------------------------------------------------------

function Thread({ page, me, reload }: { page: MatchPageView; me: Me | null; reload: () => Promise<void> }) {
  const [body, setBody] = useState('');
  const { busy, error, run } = useRunner(reload);
  return (
    <section className="t-section">
      <h2>Messages</h2>
      <p className="hint">Only the two players and the tournament director see this thread.</p>
      {page.messages.length === 0 && <p className="dim">No messages yet.</p>}
      <ul className="t-thread">
        {page.messages.map((msg) => (
          <li key={msg.id} data-mine={msg.author.id === me?.playerId || undefined}>
            <div className="t-thread-head">
              <strong>{msg.author.name}</strong>
              <span className="dim">{formatWhen(msg.createdAt)}</span>
              {msg.body !== null && (msg.author.id === me?.playerId || page.me.isDirector) && (
                <button
                  type="button"
                  className="linkish danger"
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm('Delete this message?')) {
                      void run(() => tournamentDeleteMessage({ data: { messageId: msg.id } }));
                    }
                  }}
                >
                  Delete
                </button>
              )}
            </div>
            {msg.body === null ? (
              <p className="dim">
                <em>{msg.deletedByDirector ? 'Removed by the director.' : 'Deleted.'}</em>
              </p>
            ) : (
              <p>{msg.body}</p>
            )}
          </li>
        ))}
      </ul>
      <form
        className="t-actions"
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => tournamentPost({ data: { matchId: page.match.id, body } })).then(
            (ok) => ok && setBody(''),
          );
        }}
      >
        <textarea
          className="t-input t-textarea"
          maxLength={1000}
          rows={2}
          placeholder="Write a message"
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
        <button type="submit" className="btn" disabled={busy || !body.trim()}>
          Send
        </button>
        {error && <p className="t-error">{error}</p>}
      </form>
    </section>
  );
}
