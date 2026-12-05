// Download a library map version: a redirect to a short-lived presigned R2
// URL that saves under the uploader's file name. Public: players need the
// map to play their match.
//
//   GET /api/tournament-maps/{versionId}  → 302 | 404

import { createFileRoute } from '@tanstack/react-router';
import { mapDownload } from '../server/tournament-uploads';
import { downloadUrl, storageConfigured } from '../server/storage';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const Route = createFileRoute('/api/tournament-maps/$versionId')({
  server: {
    handlers: {
      GET: async ({ params }) => {
        const map =
          UUID.test(params.versionId) && storageConfigured() ? await mapDownload(params.versionId) : null;
        if (!map)
          return new Response('No such map.', { status: 404, headers: { 'Cache-Control': 'no-store' } });
        const url = await downloadUrl(map.key, map.fileName, 5 * 60);
        return new Response(null, { status: 302, headers: { Location: url, 'Cache-Control': 'no-store' } });
      },
    },
  },
});
