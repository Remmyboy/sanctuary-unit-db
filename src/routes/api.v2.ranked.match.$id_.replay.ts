// Reserves a ranked match's replay and hands out presigned R2 URLs, exactly
// like the legacy /api/mm/match/{id}/replay.
//
//   POST /api/v2/ranked/match/{id}/replay  { sizeBytes, sha256, gameVersion, buildId, mapPath, fileName, sidecarBytes }
//   → { apiVersion, upload: { url, sidecarUrl }, expiresAt } | { skip: 'stored' } | { retryAfterS }

import { createFileRoute } from '@tanstack/react-router';
import { presign, storageConfigured } from '../server/storage';
import { badRequest, gamePlayer, isMatchId, notFound, readBody, v2, v2Error } from '../server/ranked/http';
import {
  UPLOADABLE_PHASES,
  loadRankedUploadTarget,
  pruneRankedReplays,
  reserveRankedReplay,
} from '../server/ranked/uploads';
import {
  mapStem,
  parseReplaySlot,
  REPLAY_MAX_BYTES,
  SIDECAR_MAX_BYTES,
  UPLOAD_URL_TTL_S,
} from '../lib/match-replay';

export const Route = createFileRoute('/api/v2/ranked/match/$id_/replay')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const me = await gamePlayer(request);
        if (me instanceof Response) return me;
        if (!isMatchId(params.id)) return notFound();
        if (!storageConfigured()) {
          return v2Error(503, 'unavailable', 'Replay storage is not set up.', { retryAfterS: 3600 });
        }
        const body = await readBody(request, 4096);
        const slot = parseReplaySlot(body);
        if (typeof slot === 'string') return badRequest(slot);
        if (slot.sizeBytes > REPLAY_MAX_BYTES || slot.sidecarBytes > SIDECAR_MAX_BYTES) {
          return v2Error(413, 'too_large', 'Replay too large.');
        }
        const match = await loadRankedUploadTarget(params.id);
        if (!match || !match.players.some((p) => p.playerId === me.playerId)) return notFound();
        if (!UPLOADABLE_PHASES.includes(match.phase)) {
          return v2Error(409, 'wrong_phase', 'The match has not been played.');
        }
        if (mapStem(match.mapPath) !== mapStem(slot.mapPath)) return badRequest('mapPath (a different map)');

        await pruneRankedReplays().catch((e: Error) =>
          console.warn(`[ranked replays] prune failed: ${e.message}`),
        );
        const result = await reserveRankedReplay(params.id, match.createdAt, me.playerId, slot);
        if (result.kind === 'stored') return v2(200, { skip: 'stored' });
        if (result.kind === 'busy') return v2(200, { retryAfterS: result.retryAfterS });
        return v2(200, {
          upload: {
            url: await presign('PUT', result.objectKey, UPLOAD_URL_TTL_S),
            sidecarUrl: result.sidecarKey ? await presign('PUT', result.sidecarKey, UPLOAD_URL_TTL_S) : null,
          },
          expiresAt: new Date(Date.now() + UPLOAD_URL_TTL_S * 1000).toISOString(),
        });
      },
    },
  },
});
