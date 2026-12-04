// The shared map library: custom maps hosts upload as zips for their
// tournaments' rounds. Any host can use any map; only the uploader (or an
// admin) can rename it, upload a new version, or hide it from the pickers.

import { useCallback, useEffect, useState } from 'react';
import { Link, createFileRoute } from '@tanstack/react-router';
import { loadMe } from '../lib/auth';
import { formatBytes, formatWhen } from '../lib/tournament/labels';
import { errorText, putFile } from '../lib/tournament/upload';
import { mapLibrary, mapRename, mapSetHidden, mapUploadDone, mapUploadStart } from '../server/tournament-fns';
import type { Me } from '../lib/ladder-types';
import type { LibraryMap } from '../server/tournament-uploads';

const MAX_BYTES = 50 * 1024 * 1024;

export const Route = createFileRoute('/tournaments_/maps')({
  ssr: false,
  head: () => ({
    meta: [{ title: 'Tournament map library — SanctuaryDB' }, { name: 'robots', content: 'noindex' }],
  }),
  component: MapsPage,
});

// Uploads a zip to a new map (name) or a new version of one (mapId).
async function uploadMap(
  target: { name: string } | { mapId: string },
  file: File,
  onProgress: (p: number) => void,
): Promise<void> {
  if (!/\.zip$/i.test(file.name)) throw new Error('Maps are uploaded as .zip files.');
  if (file.size > MAX_BYTES) throw new Error(`That file is ${formatBytes(file.size)}; the limit is 50 MB.`);
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  if (head[0] !== 0x50 || head[1] !== 0x4b || head[2] !== 0x03 || head[3] !== 0x04) {
    throw new Error("That file isn't a zip.");
  }
  const { versionId, putUrl } = await mapUploadStart({
    data: { ...target, fileName: file.name, sizeBytes: file.size },
  });
  await putFile(putUrl, file, onProgress);
  await mapUploadDone({ data: { versionId } });
}

function MapsPage() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [maps, setMaps] = useState<LibraryMap[] | null | undefined>(undefined);
  const reload = useCallback(
    () =>
      mapLibrary()
        .then(setMaps)
        .catch(() => setMaps(null)),
    [],
  );
  useEffect(() => {
    void loadMe().then(setMe);
    void reload();
  }, [reload]);

  if (me === undefined) return <main className="t-page" />;
  const isHost = !!me && (me.isHost || me.isAdmin);
  if (!isHost) {
    return (
      <main className="profile">
        <p className="empty">
          The map library is for tournament hosts. <Link to="/tournaments">All tournaments</Link>
        </p>
      </main>
    );
  }

  return (
    <main className="t-page">
      <Link to="/tournaments" className="linkish back">
        ← Tournaments
      </Link>
      <header className="t-head">
        <div>
          <h1 className="t-title">Map library</h1>
          <p className="hint">
            Custom maps for tournament rounds, shared by all hosts. Upload the map as a .zip (up to 50 MB);
            players download it from their match page. A new version doesn't change rounds that already use an
            older one.
          </p>
        </div>
      </header>
      <NewMap onDone={reload} />
      {maps === undefined ? null : maps === null ? (
        <p className="empty">The map library isn't reachable right now.</p>
      ) : maps.length === 0 ? (
        <p className="empty">No maps yet.</p>
      ) : (
        <div className="t-maps">
          {maps.map((m) => (
            <MapCard key={m.id} map={m} canEdit={m.mine || !!me?.isAdmin} onChange={reload} />
          ))}
        </div>
      )}
    </main>
  );
}

function NewMap({ onDone }: { onDone: () => Promise<void> }) {
  const [name, setName] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  return (
    <form
      className="t-section t-actions"
      onSubmit={(e) => {
        e.preventDefault();
        if (!file) return;
        setError(null);
        setProgress(0);
        uploadMap({ name: name.trim() }, file, setProgress)
          .then(async () => {
            setName('');
            setFile(null);
            await onDone();
          })
          .catch((err) => setError(errorText(err)))
          .finally(() => setProgress(null));
      }}
    >
      <input
        className="t-input"
        placeholder="Map name"
        maxLength={80}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <label className="btn">
        {file ? `${file.name} (${formatBytes(file.size)})` : 'Choose a .zip'}
        <input
          hidden
          type="file"
          accept=".zip,application/zip"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        />
      </label>
      <button type="submit" className="btn primary" disabled={!file || !name.trim() || progress !== null}>
        {progress === null ? 'Upload map' : `${Math.round(progress * 100)}%`}
      </button>
      {error && <p className="t-error">{error}</p>}
    </form>
  );
}

function MapCard({
  map,
  canEdit,
  onChange,
}: {
  map: LibraryMap;
  canEdit: boolean;
  onChange: () => Promise<void>;
}) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = (fn: () => Promise<unknown>) => {
    setError(null);
    fn()
      .then(onChange)
      .catch((e) => setError(errorText(e)));
  };
  const latest = map.versions[0];

  return (
    <div className="t-map" data-hidden={map.hidden || undefined}>
      <div className="t-map-head">
        {renaming === null ? (
          <strong>{map.name}</strong>
        ) : (
          <form
            className="t-actions"
            onSubmit={(e) => {
              e.preventDefault();
              run(async () => {
                await mapRename({ data: { mapId: map.id, name: renaming.trim() } });
                setRenaming(null);
              });
            }}
          >
            <input
              className="t-input"
              value={renaming}
              maxLength={80}
              autoFocus
              onChange={(e) => setRenaming(e.target.value)}
            />
            <button type="submit" className="btn" disabled={!renaming.trim()}>
              Save
            </button>
            <button type="button" className="linkish" onClick={() => setRenaming(null)}>
              Cancel
            </button>
          </form>
        )}
        {map.hidden && <span className="badge">hidden</span>}
      </div>
      <p className="dim">
        by {map.uploader.name} · v{latest.version} · {formatBytes(latest.sizeBytes)} ·{' '}
        {formatWhen(latest.createdAt)}
        {map.usedBy > 0 && ` · used in ${map.usedBy} tournament${map.usedBy === 1 ? '' : 's'}`}
      </p>
      <div className="t-actions">
        <a className="btn" href={`/api/tournament-maps/${latest.id}`}>
          Download
        </a>
        {canEdit && (
          <>
            <label className="btn">
              {progress === null ? 'Upload new version' : `${Math.round(progress * 100)}%`}
              <input
                hidden
                type="file"
                accept=".zip,application/zip"
                disabled={progress !== null}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (!f) return;
                  setProgress(0);
                  run(() => uploadMap({ mapId: map.id }, f, setProgress).finally(() => setProgress(null)));
                }}
              />
            </label>
            {renaming === null && (
              <button type="button" className="linkish" onClick={() => setRenaming(map.name)}>
                Rename
              </button>
            )}
            <button
              type="button"
              className="linkish"
              onClick={() => run(() => mapSetHidden({ data: { mapId: map.id, hidden: !map.hidden } }))}
            >
              {map.hidden ? 'Unhide' : 'Hide from pickers'}
            </button>
          </>
        )}
      </div>
      {map.versions.length > 1 && (
        <details className="t-versions">
          <summary className="dim">Older versions</summary>
          <ul>
            {map.versions.slice(1).map((v) => (
              <li key={v.id}>
                <a href={`/api/tournament-maps/${v.id}`}>v{v.version}</a>{' '}
                <span className="dim">
                  {v.fileName} · {formatBytes(v.sizeBytes)} · {formatWhen(v.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {error && <p className="t-error">{error}</p>}
    </div>
  );
}
