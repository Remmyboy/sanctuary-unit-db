// The director's controls for one match, on its page and in the manage
// page's queue: a walkover to either player, a double disqualification,
// sending a played match back to be played again, and moving its deadline.
// Every decision is previewed first: the director sees which later matches it
// undoes (and their ratings) before anything is saved.

import { useState } from 'react';
import { fromLocalInput, toLocalInput } from '../../lib/tournament/labels';
import { errorText } from '../../lib/tournament/upload';
import { tournamentDecide, tournamentExtend, tournamentPreviewDecision } from '../../server/tournament-fns';
import type {
  DecisionPreview,
  DirectorDecision,
  PlayerRef,
  UndoneMatchView,
} from '../../lib/tournament/views';

const resultOf = (u: UndoneMatchView): string => {
  const name = (id: string | null) => (id === u.a?.id ? u.a?.name : id === u.b?.id ? u.b?.name : '?');
  if (u.state === 'final') {
    if (u.aGames + u.bGames > 0) return `${u.aGames}–${u.bGames}`;
    return u.winnerId ? `${name(u.winnerId)} by walkover` : 'both disqualified';
  }
  if (u.state === 'reported' || u.state === 'disputed') return `a ${u.state} result`;
  return 'not played yet';
};

function describe(d: DirectorDecision, a: PlayerRef | null, b: PlayerRef | null): string {
  switch (d.kind) {
    case 'walkover':
      return `${(d.winner === 'a' ? a : b)?.name} wins by walkover (no games are rated).`;
    case 'double-dq':
      return 'Both players are disqualified: nobody goes through.';
    case 'replay':
      return 'The result is cleared (and its ratings reversed): the match is played again.';
    case 'series': {
      const aw = d.games.filter((g) => g.winner === 'a').length;
      return `The result becomes ${a?.name} ${aw}–${d.games.length - aw} ${b?.name}.`;
    }
  }
}

const CONFIRM_LABEL = (d: DirectorDecision, a: PlayerRef | null, b: PlayerRef | null): string =>
  d.kind === 'walkover'
    ? `Give ${(d.winner === 'a' ? a : b)?.name} the win`
    : d.kind === 'double-dq'
      ? 'Disqualify both'
      : d.kind === 'replay'
        ? 'Send it back'
        : 'Save the result';

// A decision waiting on the director's say-so: what it does, the later
// matches it undoes, and any warnings. Shown in place of the controls.
export function DecisionConfirm({
  decision,
  preview,
  a,
  b,
  busy,
  onConfirm,
  onCancel,
}: {
  decision: DirectorDecision;
  preview: DecisionPreview;
  a: PlayerRef | null;
  b: PlayerRef | null;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const n = preview.undone.length;
  return (
    <div className="t-decision" role="group" aria-label="Confirm the decision">
      <p className="t-decision-what">{describe(decision, a, b)}</p>
      {n > 0 ? (
        <>
          <p>
            This also undoes {n} later match{n === 1 ? '' : 'es'} and reverses {n === 1 ? 'its' : 'their'}{' '}
            ratings:
          </p>
          <ul className="t-undone">
            {preview.undone.map((u) => (
              <li key={u.matchId}>
                <span className="dim">{u.label}</span>
                <span>
                  {u.a?.name ?? '?'} vs {u.b?.name ?? '?'}
                </span>
                <span className="t-undone-result">{resultOf(u)}</span>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="dim">No other match is affected.</p>
      )}
      {preview.warnings.map((w) => (
        <p key={w} className="t-warning">
          {w}
        </p>
      ))}
      <div className="t-actions">
        <button
          type="button"
          className={`btn ${decision.kind === 'double-dq' || n > 0 ? 'danger' : 'primary'}`}
          disabled={busy}
          onClick={onConfirm}
        >
          {CONFIRM_LABEL(decision, a, b)}
        </button>
        <button type="button" className="linkish" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

interface Props {
  matchId: string;
  a: PlayerRef | null;
  b: PlayerRef | null;
  played: boolean; // has a result or report to send back
  canDecide: boolean;
  canExtend: boolean;
  deadline: string | null;
  extended: boolean;
  after: () => Promise<unknown>;
}

export function DirectorActions({
  matchId,
  a,
  b,
  played,
  canDecide,
  canExtend,
  deadline,
  extended,
  after,
}: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [until, setUntil] = useState(toLocalInput(deadline));
  const [seen, setSeen] = useState(deadline);
  if (seen !== deadline) {
    setSeen(deadline);
    setUntil(toLocalInput(deadline));
  }

  const [pending, setPending] = useState<{ decision: DirectorDecision; preview: DecisionPreview } | null>(
    null,
  );

  const go = async (fn: () => Promise<unknown>, refresh = true) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      if (refresh) await after();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  // Every decision is previewed first; the confirm panel then applies it.
  const decide = (decision: DirectorDecision) =>
    go(async () => {
      const preview = await tournamentPreviewDecision({ data: { matchId, decision } });
      setPending({ decision, preview });
    }, false);

  if (pending) {
    return (
      <div className="t-director">
        <DecisionConfirm
          {...pending}
          a={a}
          b={b}
          busy={busy}
          onCancel={() => setPending(null)}
          onConfirm={() =>
            void go(async () => {
              await tournamentDecide({ data: { matchId, decision: pending.decision } });
              setPending(null);
            })
          }
        />
        {error && <p className="t-error">{error}</p>}
      </div>
    );
  }

  return (
    <div className="t-director">
      {canDecide && (
        <div className="t-actions">
          <button
            type="button"
            className="btn t-btn-sm"
            disabled={busy}
            onClick={() => void decide({ kind: 'walkover', winner: 'a' })}
          >
            {a?.name} wins (walkover)
          </button>
          <button
            type="button"
            className="btn t-btn-sm"
            disabled={busy}
            onClick={() => void decide({ kind: 'walkover', winner: 'b' })}
          >
            {b?.name} wins (walkover)
          </button>
          <button
            type="button"
            className="btn danger t-btn-sm"
            disabled={busy}
            onClick={() => void decide({ kind: 'double-dq' })}
          >
            Disqualify both
          </button>
          {played && (
            <button
              type="button"
              className="btn t-btn-sm"
              disabled={busy}
              onClick={() => void decide({ kind: 'replay' })}
            >
              Send back to be played
            </button>
          )}
        </div>
      )}
      {canExtend && (
        <form
          className="t-actions"
          onSubmit={(e) => {
            e.preventDefault();
            void go(() => tournamentExtend({ data: { matchId, until: fromLocalInput(until) } }));
          }}
        >
          <span className="t-extend-quick">
            <span className="dim">More time:</span>
            {[1, 2].map((days) => (
              <button
                key={days}
                type="button"
                className="btn t-btn-sm"
                disabled={busy}
                onClick={() => {
                  // From the deadline, or from now if it has passed.
                  const base = Math.max(Date.now(), deadline ? new Date(deadline).getTime() : 0);
                  void go(() =>
                    tournamentExtend({
                      data: { matchId, until: new Date(base + days * 86_400_000).toISOString() },
                    }),
                  );
                }}
              >
                +{days} day{days === 1 ? '' : 's'}
              </button>
            ))}
          </span>
          <label className="t-field">
            <span>Or set the deadline</span>
            <input
              className="t-input"
              type="datetime-local"
              value={until}
              onChange={(e) => setUntil(e.target.value)}
            />
          </label>
          <button
            type="submit"
            className="btn t-btn-sm"
            disabled={busy || !until || until === toLocalInput(deadline)}
          >
            Set
          </button>
          {extended && (
            <button
              type="button"
              className="linkish"
              disabled={busy}
              onClick={() => void go(() => tournamentExtend({ data: { matchId, until: null } }))}
            >
              Back to the round’s deadline
            </button>
          )}
        </form>
      )}
      {error && <p className="t-error">{error}</p>}
    </div>
  );
}
