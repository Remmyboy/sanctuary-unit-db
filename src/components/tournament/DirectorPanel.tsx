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

export function previewText(
  d: DirectorDecision,
  a: PlayerRef | null,
  b: PlayerRef | null,
  p: DecisionPreview,
): string {
  const lines = [describe(d, a, b)];
  if (p.undone.length) {
    lines.push(
      '',
      `This also undoes ${p.undone.length} later match${p.undone.length === 1 ? '' : 'es'}, reversing any ratings:`,
      ...p.undone.map((u) => `• ${u.label}: ${u.a?.name ?? '?'} vs ${u.b?.name ?? '?'} (${resultOf(u)})`),
    );
  }
  if (p.warnings.length) lines.push('', ...p.warnings.map((w) => `⚠ ${w}`));
  lines.push('', 'Go ahead?');
  return lines.join('\n');
}

// Previews the decision, asks, and applies it. False when the director
// backed out.
export async function decideWithPreview(
  matchId: string,
  d: DirectorDecision,
  a: PlayerRef | null,
  b: PlayerRef | null,
): Promise<boolean> {
  const preview = await tournamentPreviewDecision({ data: { matchId, decision: d } });
  if (!window.confirm(previewText(d, a, b, preview))) return false;
  await tournamentDecide({ data: { matchId, decision: d } });
  return true;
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

  const go = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      if ((await fn()) !== false) await after();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const decide = (d: DirectorDecision) => go(() => decideWithPreview(matchId, d, a, b));

  return (
    <div className="t-director">
      {canDecide && (
        <div className="t-actions">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => void decide({ kind: 'walkover', winner: 'a' })}
          >
            {a?.name} wins (walkover)
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => void decide({ kind: 'walkover', winner: 'b' })}
          >
            {b?.name} wins (walkover)
          </button>
          <button
            type="button"
            className="btn danger"
            disabled={busy}
            onClick={() => void decide({ kind: 'double-dq' })}
          >
            Disqualify both
          </button>
          {played && (
            <button
              type="button"
              className="btn"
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
          <label className="t-field">
            <span>Deadline for this match</span>
            <input
              className="t-input"
              type="datetime-local"
              value={until}
              onChange={(e) => setUntil(e.target.value)}
            />
          </label>
          <button type="submit" className="btn" disabled={busy || !until || until === toLocalInput(deadline)}>
            Extend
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
