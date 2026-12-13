// The shared shape of the /api/v2/ranked/match/{id} answers: authenticate,
// run the action under the ranked lock, answer with the match as the
// caller sees it (or the action's error), plus the long-poll fields
// (src/server/ranked/long-poll.ts). Server only.

import type { Tx } from '../db';
import type { RankedSettings } from '../../lib/ranked/settings';
import type { GameMatchView } from '../../lib/ranked/types';
import { loadSettings, rankedState, rankedTx } from './core';
import { gameMatchView, loadMatch, tick, type ActionError } from './match';
import { gamePlayer, isMatchId, notFound, v2, v2Error } from './http';
import { stateKey } from './long-poll';

async function matchView(tx: Tx, matchId: string, playerId: string): Promise<GameMatchView | null> {
  const m = await loadMatch(tx, matchId);
  if (!m || !m.players.some((p) => p.player_id === playerId)) return null;
  const season = (await rankedState(tx)).seasons.find((s) => s.id === m.match.season_id) ?? null;
  return gameMatchView(m, playerId, season);
}

// The match as a poll sees it: due timeouts run first.
export const readGameMatch = (matchId: string, playerId: string): Promise<GameMatchView | null> =>
  rankedTx(async (tx) => {
    await tick(tx);
    return matchView(tx, matchId, playerId);
  }, 'ranked match get');

export const matchBody = (match: GameMatchView, settings: RankedSettings) => ({
  match,
  stateKey: stateKey(match),
  pollMs: settings.longPollS > 0 ? 0 : settings.pollMs,
});

export async function matchResponse(tx: Tx, matchId: string, playerId: string): Promise<Response> {
  const match = await matchView(tx, matchId, playerId);
  if (!match) return notFound();
  return v2(200, matchBody(match, await loadSettings(tx)));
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
