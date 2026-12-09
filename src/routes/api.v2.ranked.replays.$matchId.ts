// Download a ranked match's replay: a redirect to a short-lived presigned
// R2 URL, like /api/replays/{matchId} for the legacy ladder. Public.
//
//   GET /api/v2/ranked/replays/{matchId} → 302 | 404

import { createFileRoute } from '@tanstack/react-router';
import { downloadUrl, storageConfigured } from '../server/storage';
import { isMatchId } from '../server/ranked/http';
import { loadRankedReplay } from '../server/ranked/uploads';
import { DOWNLOAD_URL_TTL_S } from '../lib/match-replay';

const missing = () =>
  new Response('No replay for this match.', {
    status: 404,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });

export const Route = createFileRoute('/api/v2/ranked/replays/$matchId')({
  server: {
    handlers: {
      GET: async ({ params }) => {
        if (!isMatchId(params.matchId) || !storageConfigured()) return missing();
        const replay = await loadRankedReplay(params.matchId);
        if (!replay || replay.status !== 'ready') return missing();
        const url = await downloadUrl(replay.object_key, replay.file_name, DOWNLOAD_URL_TTL_S);
        return new Response(null, { status: 302, headers: { Location: url, 'Cache-Control': 'no-store' } });
      },
    },
  },
});
