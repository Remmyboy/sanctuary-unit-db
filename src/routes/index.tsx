import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { loadData } from '../lib/data';
import {
  DEFAULT_STATUS,
  DOMAIN_NAMES,
  METRICS,
  STATUS_LABELS,
  activeFactions,
  buildGroups,
  tierPill,
  visibleGroups,
  type BoardFilters,
  type Group,
  type SortKey,
} from '../lib/board';
import type { Faction, Unit } from '../lib/types';
import { tierKey, tierKeyLabel } from '../lib/format';
import { FACTION_COLOURS } from '../lib/faction-colours';
import { FactionEmblem } from '../components/FactionEmblem';
import { CompactBoard } from '../components/CompactBoard';
import { CompareTray } from '../components/CompareTray';
import { COMPARE_MAX, parseCompare, togglePick } from '../lib/compare';
import { str } from '../lib/search';
import { UnitCard } from '../components/UnitCard';
import { DetailPanel } from '../components/DetailPanel';
import { HeaderSearch } from '../components/HeaderSearch';
import { GameVersion } from '../components/GameVersion';
import { HeadStat, PageHead } from '../components/PageHead';
import { BalanceStrip, BalanceToggle } from '../components/BalanceToggle';
import { parseBalance, type Balance } from '../lib/balance-patch';
import { isPreviewBot } from '../lib/link-preview';

// Filters, sort, search, the open unit, the view and the units picked for
// comparison all live in the URL — same param names and comma-joined encoding
// as the pre-framework site, so shared links and bookmarks keep working.
interface BoardSearch {
  q?: string;
  faction?: string;
  domain?: string;
  tier?: string;
  role?: string;
  status?: string;
  sort?: SortKey;
  unit?: string;
  /** Absent means the card board; the only other view is compact tiles. */
  view?: 'compact';
  /** Units picked for comparison, comma-joined ids. */
  compare?: string;
  /** Show the numbers with a balance mod applied; absent means the game's. */
  balance?: Balance;
}

// The factory roles were plain Air / Land / Naval until October 2026, which read
// like the Domain filter. Old links still pick the factories.
const RENAMED_ROLES: Record<string, string> = {
  Air: 'Air Factory',
  Land: 'Land Factory',
  Naval: 'Naval Factory',
};
const roleParam = (v: unknown): string | undefined =>
  str(v)
    ?.split(',')
    .map((r) => RENAMED_ROLES[r] ?? r)
    .join(',');

export const Route = createFileRoute('/')({
  // Data comes from /data/units.json at runtime; there is nothing to render on
  // the (static, prerendered) server side.
  ssr: false,
  validateSearch: (raw: Record<string, unknown>): BoardSearch => ({
    q: str(raw.q),
    faction: str(raw.faction),
    domain: str(raw.domain),
    tier: str(raw.tier),
    role: roleParam(raw.role),
    status: str(raw.status),
    sort: Object.hasOwn(METRICS, String(raw.sort)) ? (String(raw.sort) as SortKey) : undefined,
    unit: str(raw.unit),
    view: raw.view === 'compact' ? 'compact' : undefined,
    compare: str(raw.compare),
    balance: parseBalance(raw.balance),
  }),
  head: () => ({
    meta: [
      { title: 'Units — SanctuaryDB' },
      {
        name: 'description',
        content:
          'Browse every unit in Sanctuary: Shattered Sun with costs, stats and build trees, generated directly from the game files.',
      },
    ],
  }),
  // A shared /?unit= link, fetched by Discord or another link-preview crawler,
  // gets a page describing that unit instead of the app, which crawlers can't
  // run (see lib/link-preview). Everyone else falls through to the app.
  server: {
    handlers: {
      GET: async ({ request, next }) => {
        const url = new URL(request.url);
        if (!url.searchParams.has('unit') || !isPreviewBot(request.headers.get('user-agent'))) return next();
        const { unitEmbedResponse } = await import('../server/unit-embed');
        return (await unitEmbedResponse(url)) ?? next();
      },
    },
  },
  loaderDeps: ({ search }) => ({ balance: search.balance }),
  loader: ({ deps }) => loadData(deps.balance),
  component: BoardPage,
});

const toSet = (raw: string | undefined): Set<string> => new Set((raw ?? '').split(',').filter(Boolean));

// Availability defaults to In game, so an absent param means the default and
// `any` means the deliberate choice of no filter at all.
const statusToSet = (raw: string | undefined): Set<string> =>
  raw === undefined ? new Set([DEFAULT_STATUS]) : raw === 'any' ? new Set() : toSet(raw);

function BoardPage() {
  const loaded = Route.useLoaderData();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });

  // Filters live in the URL, but changing one is in-page state, not a new page:
  // keep the scroll position rather than the router's default jump to the top.
  const patch = useCallback(
    (p: Partial<BoardSearch>) =>
      navigate({ search: (prev: BoardSearch) => ({ ...prev, ...p }), replace: true, resetScroll: false }),
    [navigate],
  );

  // Keyed on the filter params themselves, not the whole search: opening a
  // unit or picking one to compare changes the search too, and shouldn't
  // refilter the board.
  const filters: BoardFilters = useMemo(
    () => ({
      faction: toSet(search.faction),
      domain: toSet(search.domain),
      tier: toSet(search.tier),
      role: toSet(search.role),
      status: statusToSet(search.status),
      search: search.q ?? '',
    }),
    [search.faction, search.domain, search.tier, search.role, search.status, search.q],
  );
  const sort: SortKey = search.sort ?? 'default';

  const groups = useMemo(() => buildGroups(loaded.data.units), [loaded]);
  const visible = useMemo(() => visibleGroups(groups, filters, sort), [groups, filters, sort]);
  const factions = useMemo(() => activeFactions(filters.faction), [filters.faction]);
  const shownCount = visible.reduce((n, g) => n + g.units.length, 0);
  // Per-faction counts for the masthead, following the filters like the board.
  const perFaction = useMemo(() => {
    const counts = new Map<Faction, number>();
    for (const g of visible) for (const u of g.units) counts.set(u.faction, (counts.get(u.faction) ?? 0) + 1);
    return counts;
  }, [visible]);

  // The click handlers stay the same function from render to render, so the
  // memoised cards don't all re-render when only the open unit changes.
  const openDetail = useCallback((id: string) => patch({ unit: id }), [patch]);
  const closeDetail = useCallback(() => patch({ unit: undefined }), [patch]);
  const selected = search.unit ? loaded.byId.get(search.unit) : undefined;

  // Compare mode turns a click on a card or tile from "open it" into "pick it".
  // The mode is this visit's state; the picks are in the URL.
  const [picking, setPicking] = useState(false);
  const known = useCallback((id: string) => loaded.byId.has(id), [loaded.byId]);
  const picks = useMemo(() => parseCompare(search.compare, known), [search.compare, known]);
  const pickedUnits = picks.map((id) => loaded.byId.get(id)!);
  const setPicks = (ids: string[]) => patch({ compare: ids.length ? ids.join(',') : undefined });
  // Toggled against the picks in the URL at the time rather than this
  // render's, which is what lets it stay stable as the picks change.
  const togglePicked = useCallback(
    (id: string) =>
      navigate({
        search: (prev: BoardSearch) => {
          const ids = togglePick(parseCompare(prev.compare, known), id);
          return { ...prev, compare: ids.length ? ids.join(',') : undefined };
        },
        replace: true,
        resetScroll: false,
      }),
    [navigate, known],
  );
  const onUnitClick = picking ? togglePicked : openDetail;
  const pickedSet = useMemo(() => (picking ? new Set(picks) : undefined), [picking, picks]);

  // Escape leaves compare mode, or drops a unit param that matched nothing.
  // An open drawer is a modal dialog that handles its own Escape, so while
  // one is showing this leaves the key to it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || selected) return;
      if (search.unit) closeDetail();
      else if (picking) setPicking(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [selected, search.unit, picking, closeDetail]);

  // Toggling a chip rewrites its group's param; an empty set drops the param —
  // except Availability, whose default is a real filter, so clearing it has to
  // be written out as `any` or a reload would silently re-apply the default.
  const toggle = (group: keyof Omit<BoardFilters, 'search'>, value: string) => {
    const set = new Set(filters[group]);
    set.has(value) ? set.delete(value) : set.add(value);

    if (group === 'status') {
      const isDefault = set.size === 1 && set.has(DEFAULT_STATUS);
      patch({ status: isDefault ? undefined : set.size ? [...set].join(',') : 'any' });
    } else {
      patch({ [group]: set.size ? [...set].join(',') : undefined });
    }
  };

  // Reset clears the filters, not the view (a display preference), the picks
  // or which numbers are showing.
  const reset = () =>
    navigate({
      search: { view: search.view, compare: search.compare, balance: search.balance },
      replace: true,
      resetScroll: false,
    });

  return (
    <>
      <HeaderSearch
        value={search.q ?? ''}
        // Keep the raw text: trimming here would eat the space before the next
        // word is typed. The match itself trims (see matches in lib/board).
        onChange={(q) => patch({ q: q || undefined })}
        placeholder="Search name, id, role or tag…"
        label="Search units"
      />
      <PageHead
        art="units"
        eyebrow="Database"
        title="Unit Database"
        aside={factions.map((f) => (
          <HeadStat key={f} value={perFaction.get(f) ?? 0} label={f} colour={FACTION_COLOURS[f]} />
        ))}
      >
        Every unit with costs, stats, weapons and build trees, read straight from the game files. Equivalent
        units line up across the three factions.
      </PageHead>

      <div className="toolbar">
        <span>
          {shownCount} of {loaded.data.units.length} units · {visible.length} slots
        </span>
        <div className="toolbar-controls">
          <GameVersion game={loaded.data.meta.game} generatedAt={loaded.data.meta.generatedAt} />
          <BalanceToggle
            on={!!search.balance}
            onChange={(on) => patch({ balance: on ? 'remmy' : undefined })}
          />
          <ViewToggle
            compact={search.view === 'compact'}
            onChange={(c) => patch({ view: c ? 'compact' : undefined })}
          />
          <button
            type="button"
            className="compare-toggle"
            aria-pressed={picking}
            onClick={() => setPicking(!picking)}
            title="Pick units to compare side by side"
          >
            <svg viewBox="0 0 14 14" aria-hidden="true">
              <rect x="1" y="2" width="5" height="10" rx="1" />
              <rect x="8" y="2" width="5" height="10" rx="1" />
            </svg>
            <span>Compare</span>
          </button>
          <label className="sortctl">
            Order
            <select
              value={sort}
              onChange={(e) =>
                patch({ sort: e.target.value === 'default' ? undefined : (e.target.value as SortKey) })
              }
            >
              <option value="default">Tech tree</option>
              {Object.entries(METRICS).map(([key, m]) => (
                <option key={key} value={key}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {search.balance && <BalanceStrip meta={loaded.data.meta} onOff={() => patch({ balance: undefined })} />}

      <main className={`layout${picking || picks.length ? ' has-tray' : ''}`}>
        <FilterSidebar units={loaded.data.units} filters={filters} onToggle={toggle} onReset={reset} />

        <section className="results">
          {visible.length === 0 ? (
            <p className="empty">No units match those filters.</p>
          ) : search.view === 'compact' ? (
            <CompactBoard
              groups={visible}
              factions={factions}
              sort={sort}
              iconManifest={loaded.iconManifest}
              previews={loaded.previews}
              selectedId={search.unit}
              picked={pickedSet}
              onOpen={onUnitClick}
            />
          ) : (
            <Board
              groups={visible}
              factions={factions}
              sort={sort}
              iconManifest={loaded.iconManifest}
              picked={pickedSet}
              onOpen={onUnitClick}
            />
          )}
        </section>
      </main>

      {(picking || picks.length > 0) && (
        <CompareTray
          units={pickedUnits}
          picking={picking}
          balance={search.balance}
          iconManifest={loaded.iconManifest}
          onRemove={togglePicked}
          onClear={() => setPicks([])}
        />
      )}

      {selected && (
        <DetailPanel
          unit={selected}
          loaded={loaded}
          onOpen={openDetail}
          onClose={closeDetail}
          compare={{
            picked: picks.includes(selected.id),
            full: picks.length >= COMPARE_MAX,
            onToggle: () => togglePicked(selected.id),
          }}
        />
      )}
    </>
  );
}

// Cards | Compact, in the toolbar. Labels drop to icons on a phone.
function ViewToggle({ compact, onChange }: { compact: boolean; onChange: (compact: boolean) => void }) {
  return (
    <div className="view-toggle" role="group" aria-label="View">
      <button type="button" aria-pressed={!compact} onClick={() => onChange(false)} title="Cards">
        <svg viewBox="0 0 14 14" aria-hidden="true">
          <rect x="1" y="1" width="12" height="5" rx="1" />
          <rect x="1" y="8" width="12" height="5" rx="1" />
        </svg>
        <span>Cards</span>
      </button>
      <button type="button" aria-pressed={compact} onClick={() => onChange(true)} title="Compact">
        <svg viewBox="0 0 14 14" aria-hidden="true">
          {[1, 5.5, 10].flatMap((y) =>
            [1, 5.5, 10].map((x) => <rect key={`${x}-${y}`} x={x} y={y} width="3" height="3" rx=".5" />),
          )}
        </svg>
        <span>Compact</span>
      </button>
    </div>
  );
}

/* ---------------- filters ---------------- */

function FilterSidebar({
  units,
  filters,
  onToggle,
  onReset,
}: {
  units: Unit[];
  filters: BoardFilters;
  onToggle: (group: keyof Omit<BoardFilters, 'search'>, value: string) => void;
  onReset: () => void;
}) {
  const groups = useMemo(() => {
    const distinct = <T,>(fn: (u: Unit) => T) => [...new Set(units.map(fn).filter((v) => v != null))];
    return [
      { key: 'faction' as const, title: 'Faction', values: distinct((u) => u.faction), colour: true },
      { key: 'domain' as const, title: 'Domain', values: distinct((u) => u.domain) },
      {
        key: 'tier' as const,
        title: 'Tier',
        // Commanders first, as their own chip, then T1 up.
        values: distinct(tierKey).sort((a, b) =>
          a === 'cmd' ? -1 : b === 'cmd' ? 1 : Number(a) - Number(b),
        ),
        label: tierKeyLabel,
      },
      { key: 'role' as const, title: 'Role', values: distinct((u) => u.role).sort() as string[] },
      { key: 'status' as const, title: 'Availability', values: Object.values(STATUS_LABELS) },
    ];
  }, [units]);

  return (
    <aside className="filters">
      <div className="filter-head">
        <h2>Filters</h2>
        <button type="button" className="linkish" onClick={onReset}>
          Reset
        </button>
      </div>
      <div>
        {groups.map((g) => (
          <div className="fgroup" key={g.key}>
            <h3>{g.title}</h3>
            <div className="chips">
              {g.values.map((v) => (
                <button
                  type="button"
                  className="chip"
                  key={String(v)}
                  aria-pressed={filters[g.key].has(String(v))}
                  onClick={() => onToggle(g.key, String(v))}
                >
                  {'colour' in g && g.colour ? (
                    <FactionEmblem
                      faction={String(v)}
                      colour={FACTION_COLOURS[String(v)] ?? FACTION_COLOURS.Unknown}
                    />
                  ) : null}
                  {'label' in g && g.label ? g.label(String(v)) : String(v)}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </aside>
  );
}

/* ---------------- the aligned board ---------------- */

function Board({
  groups,
  factions,
  sort,
  iconManifest,
  picked,
  onOpen,
}: {
  groups: Group[];
  factions: Faction[];
  sort: SortKey;
  iconManifest: Set<string>;
  /** Set while picking units to compare; each card then shows whether it's picked. */
  picked?: Set<string>;
  onOpen: (id: string) => void;
}) {
  const cols = { '--cols': factions.length } as React.CSSProperties;

  // Domain headings are only meaningful while in tech-tree order; a metric
  // sort mixes domains. Derived from the previous row, no render-time state.
  const headingFor = (i: number): string | null => {
    if (sort !== 'default') return null;
    const domain = groups[i].domain;
    if (i > 0 && groups[i - 1].domain === domain) return null;
    return DOMAIN_NAMES[domain] ?? domain;
  };

  return (
    <div className="board">
      <div className="col-heads" style={cols}>
        {factions.map((f) => (
          <div className="col-head" key={f} style={{ '--fc': FACTION_COLOURS[f] } as React.CSSProperties}>
            <FactionEmblem faction={f} />
            {f}
          </div>
        ))}
      </div>
      {groups.map((group, i) => {
        const heading = headingFor(i);

        return (
          <Fragment key={group.key}>
            {heading && <h2 className="domain-head">{heading}</h2>}
            <div className="slot">
              <div className="slot-label">
                {/* The commanders' row is labelled "Commander" already, so it gets no pill. */}
                {group.tier ? <span className="tier-pill">{tierPill(group.tier)}</span> : null}
                <span>{group.label}</span>
              </div>
              <div className="slot-row" style={cols}>
                {factions.map((f) => {
                  const units = group.byFaction[f] ?? [];
                  return units.length ? (
                    <div className="cell" key={f}>
                      {units.map((u) => (
                        <UnitCard
                          unit={u}
                          key={u.id}
                          iconManifest={iconManifest}
                          picked={picked?.has(u.id)}
                          onOpen={onOpen}
                        />
                      ))}
                    </div>
                  ) : (
                    <div className="cell empty-cell" aria-hidden="true" key={f} />
                  );
                })}
              </div>
            </div>
          </Fragment>
        );
      })}
    </div>
  );
}
