// End-of-match stats for a ranked match, in LadderReporter's format:
//   POST /api/v2/ranked/match/{id}/stats → { apiVersion, ok: true }

import { createFileRoute } from '@tanstack/react-router';
import { badRequest, gamePlayer, isMatchId, notFound, readBody, v2, v2Error } from '../server/ranked/http';
import { UPLOADABLE_PHASES, loadRankedUploadTarget, saveRankedStats } from '../server/ranked/uploads';
import { parseStatsUpload, STATS_MAX_BYTES } from '../lib/match-stats';

export const Route = createFileRoute('/api/v2/ranked/match/$id_/stats')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const me = await gamePlayer(request);
        if (me instanceof Response) return me;
        if (!isMatchId(params.id)) return notFound();
        const body = await readBody(request, STATS_MAX_BYTES);
        if (!body) return v2Error(413, 'too_large', 'Stats too large, or not JSON.');
        const match = await loadRankedUploadTarget(params.id);
        if (!match || !match.players.some((p) => p.playerId === me.playerId)) return notFound();
        if (!UPLOADABLE_PHASES.includes(match.phase))
          return v2Error(409, 'wrong_phase', 'The match has not been played.');
        const stats = parseStatsUpload(
          body,
          match.players.map((p) => p.steamId),
        );
        if (typeof stats === 'string') return badRequest(stats);
        await saveRankedStats(params.id, me.playerId, stats);
        return v2(200, { ok: true });
      },
    },
  },
});
