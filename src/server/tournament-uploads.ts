// Tournament uploads, stored in R2 next to the replays: page images (the
// banner and pictures in the description) and the shared map library's
// files. Nothing large passes through a function: the browser PUTs straight
// to a presigned URL, then asks the server to check what landed.
//
// Server only.

import { randomUUID } from 'node:crypto';
import { sql } from './db';
import { deleteObject, objectSize, presign, readObjectStart } from './storage';
import { isDirector } from './tournaments';
import type { Me } from '../lib/ladder-types';

// ---- images -----------------------------------------------------------------------

export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};
const UPLOAD_URL_TTL_S = 10 * 60;

// R2 key ↔ the public path the page uses (served by api.tournament-images).
export const imageKey = (tournamentId: string, file: string) => `tournament-images/${tournamentId}/${file}`;
export const imagePath = (tournamentId: string, file: string) =>
  `/api/tournament-images/${tournamentId}/${file}`;
const IMAGE_FILE = /^[0-9a-f-]{36}\.(png|jpg|webp|gif)$/;
export const isImageFile = (file: string): boolean => IMAGE_FILE.test(file);

export const imageContentType = (file: string): string =>
  ({ png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' })[file.split('.').pop()!] ??
  'application/octet-stream';

async function requireTournamentDirector(me: Me, tournamentId: string): Promise<void> {
  const [t] = await sql()<{ host_id: string }[]>`select host_id from tournaments where id = ${tournamentId}`;
  if (!t || !isDirector(me, t)) throw new Error('Only the tournament director can do that.');
}

// A presigned PUT for one image. The browser uploads, then uses `path` (in
// the description, or via setBanner).
export async function startImageUpload(
  me: Me,
  tournamentId: string,
  contentType: string,
  sizeBytes: number,
): Promise<{ putUrl: string; path: string }> {
  await requireTournamentDirector(me, tournamentId);
  const ext = IMAGE_TYPES[contentType];
  if (!ext) throw new Error('Images must be PNG, JPEG, WebP or GIF.');
  if (sizeBytes > IMAGE_MAX_BYTES) throw new Error('Images can be at most 5 MB.');
  const file = `${randomUUID()}.${ext}`;
  return {
    putUrl: await presign('PUT', imageKey(tournamentId, file), UPLOAD_URL_TTL_S),
    path: imagePath(tournamentId, file),
  };
}

// Sets (or clears, with null) the banner to an uploaded image, after checking
// it's really there and within the size limit.
export async function setBanner(me: Me, tournamentId: string, path: string | null): Promise<void> {
  await requireTournamentDirector(me, tournamentId);
  let key: string | null = null;
  if (path !== null) {
    const prefix = `/api/tournament-images/${tournamentId}/`;
    const file = path.startsWith(prefix) ? path.slice(prefix.length) : '';
    if (!isImageFile(file)) throw new Error('That is not an image uploaded for this tournament.');
    key = imageKey(tournamentId, file);
    const size = await objectSize(key);
    if (size === null) throw new Error('The image did not finish uploading. Try again.');
    if (size > IMAGE_MAX_BYTES) {
      await deleteObject(key);
      throw new Error('Images can be at most 5 MB.');
    }
  }
  await sql()`update tournaments set banner_key = ${key}, updated_at = now() where id = ${tournamentId}`;
}

export const bannerPath = (bannerKey: string | null): string | null =>
  bannerKey ? `/api/${bannerKey}` : null;

// ---- map library --------------------------------------------------------------------

export const MAP_MAX_BYTES = 50 * 1024 * 1024;
const MAP_FILE_NAME = /^[\w .()-]{1,100}\.zip$/i;

export interface LibraryMap {
  id: string;
  name: string;
  uploader: { id: string; name: string };
  hidden: boolean;
  mine: boolean;
  versions: { id: string; version: number; fileName: string; sizeBytes: number; createdAt: string }[];
  usedBy: number; // tournaments whose rounds use any version
}

export async function listMaps(me: Me | null): Promise<LibraryMap[]> {
  const rows = await sql()<
    {
      id: string;
      name: string;
      hidden: boolean;
      uploader_id: string;
      uploader_name: string;
      versions: LibraryMap['versions'] | null;
      used_by: number;
    }[]
  >`
    select m.id, m.name, m.hidden, m.uploader_id,
           coalesce(p.display_name, p.persona_name) as uploader_name,
           (select json_agg(json_build_object('id', v.id, 'version', v.version, 'fileName', v.file_name,
                    'sizeBytes', v.size_bytes, 'createdAt', v.created_at) order by v.version desc)
              from tournament_map_versions v where v.map_id = m.id and v.status = 'ready') as versions,
           (select count(distinct s.tournament_id)::int
              from tournament_round_maps rm
              join tournament_map_versions v on v.id = rm.map_version_id
              join tournament_stages s on s.id = rm.stage_id
             where v.map_id = m.id) as used_by
    from tournament_maps m join players p on p.id = m.uploader_id
    order by lower(m.name)`;
  return rows
    .filter((r) => r.versions && (!r.hidden || r.uploader_id === me?.playerId || me?.isAdmin))
    .map((r) => ({
      id: r.id,
      name: r.name,
      uploader: { id: r.uploader_id, name: r.uploader_name },
      hidden: r.hidden,
      mine: r.uploader_id === me?.playerId,
      versions: r.versions!,
      usedBy: r.used_by,
    }));
}

// Starts uploading a map: a new map (name given) or a new version of one of
// yours (mapId given). The version stays 'pending' until finishMapUpload
// checks the file.
export async function startMapUpload(
  me: Me,
  target: { mapId: string } | { name: string },
  fileName: string,
  sizeBytes: number,
): Promise<{ versionId: string; putUrl: string }> {
  if (!MAP_FILE_NAME.test(fileName)) throw new Error('Maps are uploaded as a .zip file.');
  if (!Number.isInteger(sizeBytes) || sizeBytes < 22 || sizeBytes > MAP_MAX_BYTES) {
    throw new Error('Map files can be at most 50 MB.');
  }
  let mapId: string;
  if ('mapId' in target) {
    const [m] = await sql()<
      { uploader_id: string }[]
    >`select uploader_id from tournament_maps where id = ${target.mapId}`;
    if (!m) throw new Error('No such map.');
    if (m.uploader_id !== me.playerId && !me.isAdmin) throw new Error('Only the uploader can add a version.');
    mapId = target.mapId;
  } else {
    const [m] = await sql()<{ id: string }[]>`
      insert into tournament_maps (name, uploader_id) values (${target.name}, ${me.playerId}) returning id`;
    mapId = m.id;
  }
  const [v] = await sql()<{ id: string; version: number }[]>`
    insert into tournament_map_versions (map_id, version, object_key, file_name, size_bytes)
    values (${mapId},
            (select coalesce(max(version), 0) + 1 from tournament_map_versions where map_id = ${mapId}),
            '', ${fileName}, ${sizeBytes})
    returning id, version`;
  const key = `tournament-maps/${mapId}/${v.version}/${v.id}.zip`;
  await sql()`update tournament_map_versions set object_key = ${key} where id = ${v.id}`;
  return { versionId: v.id, putUrl: await presign('PUT', key, UPLOAD_URL_TTL_S) };
}

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];

// Checks an upload landed whole and is a zip, then makes it available.
export async function finishMapUpload(me: Me, versionId: string): Promise<void> {
  const [v] = await sql()<{ object_key: string; size_bytes: number; uploader_id: string; status: string }[]>`
    select v.object_key, v.size_bytes, m.uploader_id, v.status
    from tournament_map_versions v join tournament_maps m on m.id = v.map_id where v.id = ${versionId}`;
  if (!v || (v.uploader_id !== me.playerId && !me.isAdmin)) throw new Error('No such upload.');
  if (v.status === 'ready') return;
  const size = await objectSize(v.object_key);
  const head = size === v.size_bytes ? await readObjectStart(v.object_key, 4) : null;
  if (!head || !ZIP_MAGIC.every((b, i) => head[i] === b)) {
    await deleteObject(v.object_key);
    await sql()`delete from tournament_map_versions where id = ${versionId}`;
    // A brand-new map with no file left is removed with it.
    await sql()`
      delete from tournament_maps m where not exists
        (select 1 from tournament_map_versions v where v.map_id = m.id) and m.uploader_id = ${v.uploader_id}`;
    throw new Error(
      size === null ? 'The upload did not arrive. Try again.' : 'That file is not a valid zip.',
    );
  }
  await sql()`update tournament_map_versions set status = 'ready', sha256 = null where id = ${versionId}`;
}

// Hidden maps stay usable by the tournaments that already picked them but
// aren't offered for new ones. Maps are never deleted once used.
export async function setMapHidden(me: Me, mapId: string, hidden: boolean): Promise<void> {
  const rows = await sql()`
    update tournament_maps set hidden = ${hidden}
    where id = ${mapId} and (uploader_id = ${me.playerId} or ${me.isAdmin})
    returning id`;
  if (rows.length === 0) throw new Error('Only the uploader can change that map.');
}

export async function renameMap(me: Me, mapId: string, name: string): Promise<void> {
  const rows = await sql()`
    update tournament_maps set name = ${name}
    where id = ${mapId} and (uploader_id = ${me.playerId} or ${me.isAdmin})
    returning id`;
  if (rows.length === 0) throw new Error('Only the uploader can change that map.');
}

export async function mapDownload(versionId: string): Promise<{ key: string; fileName: string } | null> {
  const [v] = await sql()<{ object_key: string; file_name: string }[]>`
    select object_key, file_name from tournament_map_versions where id = ${versionId} and status = 'ready'`;
  return v ? { key: v.object_key, fileName: v.file_name } : null;
}
