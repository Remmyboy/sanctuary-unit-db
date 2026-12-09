// Global-rating reports from every client of an eligible non-ranked game.
//
//   POST /api/v2/ratings/game { gameId, buildId, durationS, teams, hasAi, gameplayMods, victory }
//   → { apiVersion, status: 'pending'|'rated'|'ineligible'|'disputed', reason }

import { createFileRoute } from '@tanstack/react-router';
import { badRequest, closedBeforeLaunch, gamePlayer, readBody, v2, v2Error } from '../server/ranked/http';
import { reportGlobalGame } from '../server/ranked/global';
import { parseGameReport } from '../lib/ranked/global-game';

export const Route = createFileRoute('/api/v2/ratings/game')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const me = await gamePlayer(request);
        if (me instanceof Response) return me;
        const closed = await closedBeforeLaunch();
        if (closed) return closed;
        const report = parseGameReport(await readBody(request));
        if (typeof report === 'string') return badRequest(report);
        const out = await reportGlobalGame(me, report);
        if (out === 'not_a_player') return v2Error(403, 'forbidden', 'You are not a player in this game.');
        return v2(200, { ...out });
      },
    },
  },
});
