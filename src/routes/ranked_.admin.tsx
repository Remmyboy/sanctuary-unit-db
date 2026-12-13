// Ranked v2 admin: seasons (the first one's start is the cutover), their
// map pools, the tunable numbers, disputes and stuck matches, rank fixes and
// ranked bans. Renders only for the admin; every server function checks too.

import { useEffect, useState, type FormEvent } from 'react';
import { Link, createFileRoute } from '@tanstack/react-router';
import { loadMe } from '../lib/auth';
import { useNow } from '../lib/use-now';
import {
  adminRanked,
  adminRankedBan,
  adminRankedSettle,
  adminSeasonCopyMaps,
  adminSeasonDelete,
  adminSeasonMapDelete,
  adminSeasonMapSave,
  adminSeasonSave,
  adminSetRank,
  adminSettingsSave,
  type AdminRanked,
  type AdminSeason,
} from '../server/ranked-fns';
import { DEFAULT_SEASON } from '../lib/ranked/season';
import { SETTING_KEYS, settingBounds, type RankedSettings } from '../lib/ranked/settings';
import type { Me } from '../lib/ladder-types';
import type { SiteMatchView } from '../lib/ranked/types';

export const Route = createFileRoute('/ranked_/admin')({
  ssr: false,
  head: () => ({ meta: [{ title: 'Ranked admin — SanctuaryDB' }] }),
  component: RankedAdminPage,
});

// datetime-local ⇄ ISO, in the admin's own timezone.
const toLocalInput = (iso: string) => {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : '');

const SETTING_HELP: Partial<Record<keyof RankedSettings, string>> = {
  mmrBase: 'MMR at Hedgehog III, 0 LP',
  mmrPerDivision: 'MMR per division',
  lpBase: 'LP per game at an even MMR',
  lpSpread: 'max LP adjustment either way',
  lpPerDivisionGap: 'LP adjustment per division of MMR/rank gap',
  demoteLp: 'LP after a demotion',
  protectedGames: 'games of protection after a new tier',
  decayLpPerDay: 'Titan decay per idle day',
  searchStart: 'match range at join (MMR)',
  searchGrowthPerMin: 'range growth per minute',
  searchMax: 'max range',
  acceptS: 'accept check (s)',
  lobbyS: 'host lobby timeout (s)',
  joinS: 'guest join timeout (s)',
  startS: 'start timeout (s)',
  heartbeatS: 'queue drops after (s) without a poll',
  longPollS: 'hold polls open for (s), 0 = off',
  pollMs: 'pause between polls when not held (ms)',
  reportHoldS: 'first report waits for the other (s), 0 = off',
  confirmMin: 'lone-report confirm window (min)',
  abandonH: 'void unreported games after (h)',
  voidUnderS: 'void games shorter than (s)',
  freeDodges: 'free dodges per window',
  dodgeResetH: 'dodge window (h)',
  resetRd: 'RD at the start of a season (min)',
};

function RankedAdminPage() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [data, setData] = useState<AdminRanked | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    void loadMe().then(setMe);
  }, []);
  const reload = () =>
    adminRanked()
      .then(setData)
      .catch((e: Error) => setMsg(e.message));
  useEffect(() => {
    if (me?.isAdmin) void reload();
  }, [me]);

  if (me === undefined) return <main className="profile" />;
  if (!me?.isAdmin) {
    return (
      <main className="profile">
        <p className="empty">Admins only.</p>
      </main>
    );
  }
  if (!data) return <main className="profile">{msg && <p className="queue-error">{msg}</p>}</main>;

  // Runs an action; shows its problems, or reloads.
  const act = async (fn: () => Promise<{ problems: string[] } | void>) => {
    setMsg(null);
    try {
      const out = await fn();
      if (out && out.problems.length > 0) setMsg(out.problems.join(' '));
      await reload();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  return (
    <main className="profile admin ranked-admin">
      <Link to="/ranked" className="linkish back">
        ← Ranked
      </Link>
      <h1>Ranked admin</h1>
      <p className="dim">
        {data.launched
          ? 'Ranked v2 is live.'
          : 'Ranked v2 is hidden. It goes live — and the legacy ladder freezes — when the first season below starts.'}
      </p>
      {msg && <p className="queue-error">{msg}</p>}

      <section>
        <h2>Seasons</h2>
        <SeasonForm onSave={(s) => act(() => adminSeasonSave({ data: s }))} />
        {data.seasons.map((s, i) => (
          <SeasonCard key={s.id} season={s} previous={data.seasons[i + 1] ?? null} act={act} />
        ))}
      </section>

      <section>
        <h2>Disputes</h2>
        <MatchList matches={data.disputes} act={act} empty="Nothing disputed." />
        <h2>Open matches</h2>
        <MatchList matches={data.open} act={act} empty="No match in progress." />
        <h2>Recent</h2>
        <MatchList matches={data.recent} act={act} empty="No matches yet." settled />
      </section>

      <section className="admin-cols">
        <div className="admin-col">
          <h2>Set a player’s rank</h2>
          <RankFix seasons={data.seasons} act={act} />
        </div>
        <div className="admin-col">
          <h2>Ranked bans</h2>
          <BanForm act={act} />
          {data.bans.map((b) => (
            <p key={b.steamId}>
              {b.name} <span className="dim">{b.steamId}</span> —{' '}
              {b.until ? `until ${new Date(b.until).toLocaleString()}` : 'until lifted'}
              {b.reason ? `: ${b.reason}` : ''}{' '}
              <button
                type="button"
                className="linkish"
                onClick={() => act(() => adminRankedBan({ data: { steamId: b.steamId, lift: true } }))}
              >
                Lift
              </button>
            </p>
          ))}
        </div>
      </section>

      <section>
        <h2>Settings</h2>
        <SettingsForm settings={data.settings} onSave={(s) => act(() => adminSettingsSave({ data: s }))} />
      </section>
    </main>
  );
}

type Act = (fn: () => Promise<{ problems: string[] } | void>) => Promise<void>;

function SeasonForm({
  season,
  onSave,
}: {
  season?: AdminSeason;
  onSave: (s: Record<string, unknown>) => void;
}) {
  const [open, setOpen] = useState(false);
  const now = useNow();
  const started = season ? Date.parse(season.startsAt) <= now : false;
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const minBuild = String(f.get('minBuild') ?? '').trim();
    onSave({
      id: season?.id,
      name: String(f.get('name') ?? ''),
      startsAt: fromLocalInput(String(f.get('startsAt') ?? '')),
      endsAt: fromLocalInput(String(f.get('endsAt') ?? '')),
      resetStrength: Number(f.get('resetStrength')) / 100,
      placementGames: Number(f.get('placementGames')),
      placementCap: String(f.get('placementCap') ?? ''),
      decayDays: Number(f.get('decayDays')),
      minBuild: minBuild ? Number(minBuild) : null,
    });
    setOpen(false);
  };
  if (!open) {
    return (
      <button type="button" className={season ? 'linkish' : 'btn primary'} onClick={() => setOpen(true)}>
        {season ? 'Edit' : 'New season'}
      </button>
    );
  }
  const d = season ?? { ...DEFAULT_SEASON, name: '', startsAt: '', endsAt: '' };
  return (
    <form className="ranked-form" onSubmit={submit}>
      <label>
        Name <input name="name" defaultValue={d.name} required maxLength={60} />
      </label>
      <label>
        Starts{' '}
        <input
          type="datetime-local"
          name="startsAt"
          defaultValue={d.startsAt ? toLocalInput(d.startsAt) : ''}
          required
          disabled={started}
        />
        {started && <input type="hidden" name="startsAt" value={toLocalInput(d.startsAt)} />}
      </label>
      <label>
        Ends{' '}
        <input
          type="datetime-local"
          name="endsAt"
          defaultValue={d.endsAt ? toLocalInput(d.endsAt) : ''}
          required
        />
      </label>
      <label>
        Reset strength (%){' '}
        <input
          type="number"
          name="resetStrength"
          min={0}
          max={100}
          defaultValue={Math.round(d.resetStrength * 100)}
        />
      </label>
      <label>
        Placement games{' '}
        <input
          type="number"
          name="placementGames"
          min={0}
          max={20}
          defaultValue={'placementGames' in d ? d.placementGames : 5}
        />
      </label>
      <label>
        Placement cap <input name="placementCap" defaultValue={d.placementCap} placeholder="Leviathan I" />
      </label>
      <label>
        Titan decay after (days){' '}
        <input type="number" name="decayDays" min={1} max={365} defaultValue={d.decayDays} />
      </label>
      <label>
        Minimum build{' '}
        <input type="number" name="minBuild" min={1} defaultValue={d.minBuild ?? ''} placeholder="any" />
      </label>
      <div className="match-actions">
        <button type="submit" className="btn primary">
          Save
        </button>
        <button type="button" className="linkish" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function SeasonCard({
  season: s,
  previous,
  act,
}: {
  season: AdminSeason;
  previous: AdminSeason | null;
  act: Act;
}) {
  const now = useNow();
  const phase = now < Date.parse(s.startsAt) ? 'upcoming' : now < Date.parse(s.endsAt) ? 'running' : 'ended';
  const addMap = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const name = String(f.get('name') ?? '');
    const path = String(f.get('path') ?? '');
    e.currentTarget.reset();
    void act(() => adminSeasonMapSave({ data: { seasonId: s.id, name, path, enabled: true } }));
  };
  return (
    <div className="dispute ranked-season-card">
      <div className="dispute-head">
        <strong>
          {s.name} <span className="dim">({phase})</span>
        </strong>
        <span className="dim">
          {new Date(s.startsAt).toLocaleString()} → {new Date(s.endsAt).toLocaleString()}
        </span>
      </div>
      <p className="dim">
        Reset {Math.round(s.resetStrength * 100)}% · {s.placementGames} placements, cap {s.placementCap} ·
        Titan decay after {s.decayDays} days · min build {s.minBuild ?? 'any'} · {s.players} players,{' '}
        {s.matches} matches
      </p>
      <div className="match-actions">
        <SeasonForm season={s} onSave={(v) => act(() => adminSeasonSave({ data: v }))} />
        {phase === 'upcoming' && (
          <button
            type="button"
            className="linkish danger"
            onClick={() =>
              window.confirm(`Delete ${s.name}?`) && act(() => adminSeasonDelete({ data: { id: s.id } }))
            }
          >
            Delete
          </button>
        )}
        {previous && previous.maps.length > 0 && (
          <button
            type="button"
            className="linkish"
            onClick={() => act(() => adminSeasonCopyMaps({ data: { from: previous.id, to: s.id } }))}
          >
            Copy {previous.name}’s maps
          </button>
        )}
      </div>
      <table className="lb-table">
        <tbody>
          {s.maps.map((m) => (
            <tr key={m.name}>
              <td>{m.name}</td>
              <td className="dim">{m.path}</td>
              <td>
                <button
                  type="button"
                  className="linkish"
                  onClick={() =>
                    act(() => adminSeasonMapSave({ data: { seasonId: s.id, ...m, enabled: !m.enabled } }))
                  }
                >
                  {m.enabled ? 'Enabled' : 'Disabled'}
                </button>{' '}
                <button
                  type="button"
                  className="linkish danger"
                  onClick={() => act(() => adminSeasonMapDelete({ data: { seasonId: s.id, ...m } }))}
                >
                  Remove
                </button>
              </td>
            </tr>
          ))}
          {s.maps.length === 0 && (
            <tr>
              <td className="dim">No maps — nobody can be matched in this season until one is added.</td>
            </tr>
          )}
        </tbody>
      </table>
      <form className="ranked-form inline" onSubmit={addMap}>
        <input name="name" placeholder="Map name" required />
        <input name="path" placeholder="Maps/Name/Name.sanmap" required />
        <button type="submit" className="btn">
          Add map
        </button>
      </form>
    </div>
  );
}

function MatchList({
  matches,
  act,
  empty,
  settled = false,
}: {
  matches: SiteMatchView[];
  act: Act;
  empty: string;
  settled?: boolean;
}) {
  if (matches.length === 0) return <p className="empty">{empty}</p>;
  return (
    <>
      {matches.map((m) => (
        <div className="dispute" key={m.id}>
          <div className="dispute-head">
            <Link to="/ranked/match/$matchId" params={{ matchId: m.id }}>
              <strong>
                {m.players.map((p) => `${p.name} (${p.faction})`).join(' vs ')} · {m.mapName}
              </strong>
            </Link>
            <span className="dim">
              {m.phase}
              {m.reason ? ` (${m.reason})` : ''} · {new Date(m.createdAt).toLocaleString()}
            </span>
          </div>
          {m.reports.length > 0 && (
            <p className="dim">
              Reports:{' '}
              {m.reports
                .map((r) => {
                  const by = m.players.find((p) => p.steamId === r.steamId)?.name ?? r.steamId;
                  const w = m.players.find((p) => p.steamId === r.winnerSteamId)?.name ?? 'nobody';
                  return `${by} says ${w} won (${r.endReason}, ${Math.round(r.durationS / 60)} min${r.checksum ? `, #${r.checksum.slice(0, 8)}` : ''})`;
                })
                .join('; ')}
            </p>
          )}
          {!settled && (
            <div className="match-actions">
              {m.players.map((p) => (
                <button
                  key={p.steamId}
                  type="button"
                  className="btn"
                  onClick={() =>
                    window.confirm(`Apply a win for ${p.name}?`) &&
                    act(() => adminRankedSettle({ data: { matchId: m.id, winnerSteamId: p.steamId } }))
                  }
                >
                  {p.name} won
                </button>
              ))}
              <button
                type="button"
                className="btn danger"
                onClick={() =>
                  window.confirm('Void this match? No LP or rating changes.') &&
                  act(() => adminRankedSettle({ data: { matchId: m.id, winnerSteamId: null } }))
                }
              >
                Void
              </button>
            </div>
          )}
        </div>
      ))}
    </>
  );
}

function RankFix({ seasons, act }: { seasons: AdminSeason[]; act: Act }) {
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void act(() =>
      adminSetRank({
        data: {
          seasonId: Number(f.get('seasonId')),
          steamId: String(f.get('steamId') ?? ''),
          label: String(f.get('label') ?? ''),
          lp: Number(f.get('lp') ?? 0),
        },
      }),
    );
  };
  return (
    <form className="ranked-form" onSubmit={submit}>
      <label>
        Season
        <select name="seasonId">
          {seasons.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Steam id <input name="steamId" required pattern="\d{17}" />
      </label>
      <label>
        Rank <input name="label" required placeholder="Paladin II" />
      </label>
      <label>
        LP <input type="number" name="lp" min={0} defaultValue={0} />
      </label>
      <p className="hint">Changes the visible rank only; the hidden MMR is untouched.</p>
      <button type="submit" className="btn">
        Set rank
      </button>
    </form>
  );
}

function BanForm({ act }: { act: Act }) {
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const days = Number(f.get('days') || 0);
    void act(() =>
      adminRankedBan({
        data: {
          steamId: String(f.get('steamId') ?? ''),
          reason: String(f.get('reason') ?? ''),
          days: days || null,
        },
      }),
    );
    e.currentTarget.reset();
  };
  return (
    <form className="ranked-form" onSubmit={submit}>
      <label>
        Steam id <input name="steamId" required pattern="\d{17}" />
      </label>
      <label>
        Reason <input name="reason" maxLength={200} />
      </label>
      <label>
        Days <input type="number" name="days" min={1} placeholder="until lifted" />
      </label>
      <button type="submit" className="btn danger">
        Ban from ranked
      </button>
    </form>
  );
}

function SettingsForm({
  settings,
  onSave,
}: {
  settings: RankedSettings;
  onSave: (s: Record<string, unknown>) => void;
}) {
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const out: Record<string, unknown> = {};
    for (const k of SETTING_KEYS) out[k] = Number(f.get(k));
    out.lockoutMinutes = String(f.get('lockoutMinutes') ?? '')
      .split(',')
      .map((x) => Number(x.trim()))
      .filter((x) => Number.isFinite(x) && x > 0);
    onSave(out);
  };
  return (
    <form className="ranked-form grid" onSubmit={submit}>
      {SETTING_KEYS.map((k) => {
        const [lo, hi] = settingBounds(k);
        return (
          <label key={k} title={k}>
            {SETTING_HELP[k] ?? k}
            <input type="number" name={k} min={lo} max={hi} step="any" defaultValue={settings[k]} />
          </label>
        );
      })}
      <label>
        Dodge lockouts (minutes, in order)
        <input name="lockoutMinutes" defaultValue={settings.lockoutMinutes.join(', ')} />
      </label>
      <button type="submit" className="btn primary">
        Save settings
      </button>
    </form>
  );
}
