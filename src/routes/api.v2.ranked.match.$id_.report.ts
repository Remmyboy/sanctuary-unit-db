// The end-of-game report, from both players:
//   POST /api/v2/ranked/match/{id}/report
//     { winnerSteamId, durationS, endReason, checksum?, buildId? } → { apiVersion, match }
// How reports settle a match is in src/lib/ranked/reports.ts.

import { createFileRoute } from '@tanstack/react-router';
import { badRequest, isSteamId, readBody } from '../server/ranked/http';
import { postReport } from '../server/ranked/match';
import { runMatchAction } from '../server/ranked/match-http';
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
        return runMatchAction(request, params.id, (tx, playerId) =>
          postReport(tx, params.id, playerId, report),
        );
      },
    },
  },
});
