// The shared shape of the /api/v2/ranked/match/{id}/* actions: authenticate,
// run the action under the ranked lock, answer with the match as the
// caller sees it (or the action's error). Server only.

import type { Tx } from '../db';
import { rankedState, rankedTx } from './core';
import { gameMatchView, loadMatch, type ActionError } from './match';
import { gamePlayer, isMatchId, notFound, v2, v2Error } from './http';

export async function matchResponse(tx: Tx, matchId: string, playerId: string): Promise<Response> {
  const m = await loadMatch(tx, matchId);
  if (!m || !m.players.some((p) => p.player_id === playerId)) return notFound();
  const season = (await rankedState(tx)).seasons.find((s) => s.id === m.match.season_id) ?? null;
  return v2(200, { match: gameMatchView(m, playerId, season) });
}

function errorResponse(e: ActionError): Response {
  switch (e.error) {
    case 'not_found':
      return notFound();
    case 'forbidden':
      return v2Error(403, 'forbidden', e.message);
    case 'wrong_phase':
      return v2Error(409, 'wrong_phase', e.message);
  }
}

export async function runMatchAction(
  request: Request,
  matchId: string,
  action: (tx: Tx, playerId: string) => Promise<ActionError | null>,
): Promise<Response> {
  const me = await gamePlayer(request);
  if (me instanceof Response) return me;
  if (!isMatchId(matchId)) return notFound();
  return rankedTx(async (tx) => {
    const err = await action(tx, me.playerId);
    if (err && err.error !== 'wrong_phase') return errorResponse(err);
    if (err) {
      // A wrong-phase answer still carries the match, so the game can catch up.
      const m = await matchResponse(tx, matchId, me.playerId);
      const body = (await m.json()) as Record<string, unknown>;
      return v2Error(409, 'wrong_phase', err.message, { match: body.match });
    }
    return matchResponse(tx, matchId, me.playerId);
  }, 'ranked match action');
}
