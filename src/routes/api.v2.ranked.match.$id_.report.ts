// The end-of-game report, from both players:
//   POST /api/v2/ranked/match/{id}/report
//     { winnerSteamId, durationS, endReason, checksum?, buildId? } → { apiVersion, match, stateKey, pollMs }
// How reports settle a match is in src/lib/ranked/reports.ts.
//
// The first report usually lands a moment before the other player's, so
// while the match is still waiting on it the answer is held (up to
// `reportHoldS`) and normally comes back already settled: the game's result
// screen needs no poll at all.

import { createFileRoute } from '@tanstack/react-router';
import { badRequest, gamePlayer, isSteamId, readBody, v2 } from '../server/ranked/http';
import { postReport } from '../server/ranked/match';
import { matchBody, readGameMatch, runMatchAction } from '../server/ranked/match-http';
import { holdWhileUnchanged, stateKey } from '../server/ranked/long-poll';
import { loadSettings } from '../server/ranked/core';
import { sql } from '../server/db';
import type { GameMatchView } from '../lib/ranked/types';
import { isEndReason } from '../lib/ranked/reports';

export const Route = createFileRoute('/api/v2/ranked/match/$id_/report')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const b = await readBody(request);
        if (!b) return badRequest('body');
        if (!isEndReason(b.endReason)) return badRequest('endReason');
        const winner = b.winnerSteamId ?? null;
        if (winner !== null && !isSteamId(winner)) return badRequest('winnerSteamId');
        if (winner === null && b.endReason !== 'desync') return badRequest('winnerSteamId');
        if (typeof b.durationS !== 'number' || !Number.isFinite(b.durationS) || b.durationS < 0) {
          return badRequest('durationS');
        }
        const checksum = b.checksum ?? null;
        if (checksum !== null && (typeof checksum !== 'string' || !/^[0-9a-f]{1,128}$/i.test(checksum))) {
          return badRequest('checksum');
        }
        const buildId = typeof b.buildId === 'number' && Number.isInteger(b.buildId) ? b.buildId : null;
        const report = {
          winnerSteamId: winner,
          durationS: Math.min(b.durationS, 86_400),
          endReason: b.endReason,
          checksum,
          buildId,
        };
        const res = await runMatchAction(request, params.id, (tx, playerId) =>
          postReport(tx, params.id, playerId, report),
        );
        if (res.status !== 200) return res;
        const first = ((await res.json()) as { match: GameMatchView }).match;
        const settings = await loadSettings(sql());
        if (first.phase !== 'reporting' || settings.reportHoldS === 0)
          return v2(200, matchBody(first, settings));
        const me = await gamePlayer(request);
        if (me instanceof Response) return me;
        const match = await holdWhileUnchanged<GameMatchView | null>({
          since: stateKey(first),
          holdMs: settings.reportHoldS * 1000,
          read: () => readGameMatch(params.id, me.playerId),
          key: (m) => (m ? stateKey(m) : null),
          signal: request.signal,
        });
        return v2(200, matchBody(match ?? first, settings));
      },
    },
  },
});
