// The unit data on the server, for link previews (src/lib/link-preview.ts).
// The browser fetches /data/*.json at runtime; the server bundles the same
// files, imported only when a preview is asked for.

import type { Balance } from '../lib/balance-patch';
import type { Unit, UnitsData } from '../lib/types';
import { renderPngPath } from '../lib/art';
import { iconUrl } from '../components/UnitIcon';

const SOURCES: Record<'game' | Balance, () => Promise<{ default: unknown }>> = {
  game: () => import('../../public/data/units.json'),
  remmy: () => import('../../public/data/units-balance-patch.json'),
};

const loaded = new Map<string, Promise<{ data: UnitsData; byId: Map<string, Unit> }>>();

function load(balance?: Balance) {
  const key = balance ?? 'game';
  let entry = loaded.get(key);
  if (!entry) {
    entry = SOURCES[key]().then((m) => {
      const data = m.default as UnitsData;
      return { data, byId: new Map(data.units.map((u) => [u.id, u])) };
    });
    loaded.set(key, entry);
  }
  return entry;
}

/** The unit and the data it came from, or null for an id that isn't one. */
export async function findUnit(
  id: string,
  balance?: Balance,
): Promise<{ unit: Unit; meta: UnitsData['meta'] } | null> {
  const { data, byId } = await load(balance);
  const unit = byId.get(id);
  return unit ? { unit, meta: data.meta } : null;
}

export type ArtKind = 'render' | 'preview' | 'icon';

const manifest = (load: () => Promise<{ default: unknown }>) => load().then((m) => m.default as string[]);

/**
 * The best picture a unit has, as a path under public/: the developers'
 * render (as the PNG copy, see lib/og-renders), else the game's 64px
 * thumbnail, else its strategic icon.
 */
export async function artFor(unit: Unit): Promise<{ kind: ArtKind; path: string } | null> {
  const [renders, previews, icons] = await Promise.all([
    manifest(() => import('../../public/renders/manifest.json')),
    manifest(() => import('../../public/previews/manifest.json')),
    manifest(() => import('../../public/icons/manifest.json')),
  ]);
  if (renders.includes(unit.id)) return { kind: 'render', path: renderPngPath(unit.id) };
  if (previews.includes(unit.id)) return { kind: 'preview', path: `/previews/${unit.id}.png` };
  const icon = iconUrl(unit.icon, unit.faction, new Set(icons));
  return icon ? { kind: 'icon', path: icon } : null;
}
