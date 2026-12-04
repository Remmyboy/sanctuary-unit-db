// Download one game's replay from a tournament match: a redirect to a
// short-lived presigned R2 URL. Public once the match is decided; before
// that, for the two players and the director.
//
//   GET /api/tournament-replays/{matchId}/{gameNo}  → 302 | 404

import { createFileRoute } from '@tanstack/react-router';
import { loadSessionPlayer } from '../server/player';
import { downloadUrl, storageConfigured } from '../server/storage';
import { replayDownload } from '../server/tournament-matches';
import { DOWNLOAD_URL_TTL_S } from '../lib/match-replay';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const notFound = () =>
  new Response('No replay for this game.', {
    status: 404,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });

export const Route = createFileRoute('/api/tournament-replays/$matchId/$gameNo')({
  server: {
    handlers: {
      GET: async ({ params }) => {
        const gameNo = Number(params.gameNo);
        if (!UUID.test(params.matchId) || !Number.isInteger(gameNo) || gameNo < 1 || !storageConfigured()) {
          return notFound();
        }
        const replay = await replayDownload(await loadSessionPlayer(), params.matchId, gameNo);
        if (!replay) return notFound();
        const url = await downloadUrl(replay.key, replay.fileName, DOWNLOAD_URL_TTL_S);
        return new Response(null, { status: 302, headers: { Location: url, 'Cache-Control': 'no-store' } });
      },
    },
  },
});
