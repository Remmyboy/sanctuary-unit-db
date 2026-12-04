// A tournament page image (banner or a picture in the description): a
// redirect to a presigned R2 URL. Public, like the page itself; the key is
// unguessable and the URL short-lived, so the bucket stays private.
//
//   GET /api/tournament-images/{tournamentId}/{uuid}.{png|jpg|webp|gif}  → 302 | 404

import { createFileRoute } from '@tanstack/react-router';
import { imageContentType, imageKey, isImageFile } from '../server/tournament-uploads';
import { presign, storageConfigured } from '../server/storage';

const TTL_S = 60 * 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const Route = createFileRoute('/api/tournament-images/$tournamentId/$file')({
  server: {
    handlers: {
      GET: async ({ params }) => {
        if (!UUID.test(params.tournamentId) || !isImageFile(params.file) || !storageConfigured()) {
          return new Response('Not found', { status: 404 });
        }
        const url = await presign('GET', imageKey(params.tournamentId, params.file), TTL_S, {
          'response-content-type': imageContentType(params.file),
          'response-cache-control': 'public, max-age=3600',
        });
        // Browsers may reuse the redirect for a while: the target is valid for an hour.
        return new Response(null, {
          status: 302,
          headers: { Location: url, 'Cache-Control': 'public, max-age=1800' },
        });
      },
    },
  },
});
