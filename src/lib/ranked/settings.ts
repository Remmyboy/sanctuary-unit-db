// The tunable numbers behind ranked v2. Stored as one JSON document in
// ranked_settings and edited on /ranked/admin; anything missing or invalid
// falls back to the default here, so the code never sees a half-filled
// document. Seasons carry their own per-season knobs (ranked_seasons).

export interface RankedSettings {
  // MMR ↔ rank: the MMR that matches Hedgehog III at 0 LP, and the MMR per division.
  mmrBase: number;
  mmrPerDivision: number;
  // LP per game: `lpBase` at an even MMR/rank, moved by up to ±`lpSpread`
  // as MMR runs ahead of (or behind) the visible rank.
  lpBase: number;
  lpSpread: number;
  lpPerDivisionGap: number; // LP of adjustment per division of MMR/rank gap
  demoteLp: number; // LP after a demotion (also after dropping out of Titan)
  protectedGames: number; // games after reaching a new tier that can't demote
  decayLpPerDay: number; // Titan only
  // Matchmaking.
  searchStart: number; // MMR either side at join
  searchGrowthPerMin: number;
  searchMax: number;
  // Timings (seconds).
  acceptS: number;
  lobbyS: number;
  joinS: number;
  startS: number;
  heartbeatS: number;
  // Polling: how long a poll that sends `since` is held open waiting for a
  // change (0 turns long-polling off), and the pause the game takes between
  // polls when it is off.
  longPollS: number;
  pollMs: number;
  // How long a first report's answer waits for the other player's report.
  reportHoldS: number;
  confirmMin: number;
  abandonH: number;
  voidUnderS: number;
  // Dodges.
  freeDodges: number;
  lockoutMinutes: number[];
  dodgeResetH: number;
  // Season soft reset: the RD a returning player starts the season with (at least).
  resetRd: number;
}

export const DEFAULT_SETTINGS: RankedSettings = {
  mmrBase: 1200,
  mmrPerDivision: 35,
  lpBase: 22,
  lpSpread: 8,
  lpPerDivisionGap: 4,
  demoteLp: 75,
  protectedGames: 3,
  decayLpPerDay: 25,
  searchStart: 100,
  searchGrowthPerMin: 50,
  searchMax: 600,
  acceptS: 10,
  lobbyS: 20,
  joinS: 30,
  startS: 60,
  heartbeatS: 15,
  longPollS: 25,
  pollMs: 2000,
  reportHoldS: 10,
  confirmMin: 15,
  abandonH: 3,
  voidUnderS: 120,
  freeDodges: 2,
  lockoutMinutes: [1, 5, 15, 60],
  dodgeResetH: 24,
  resetRd: 150,
};

// Bounds per numeric setting: [min, max]. Anything outside falls back.
const BOUNDS: Record<Exclude<keyof RankedSettings, 'lockoutMinutes'>, [number, number]> = {
  mmrBase: [0, 3000],
  mmrPerDivision: [5, 200],
  lpBase: [1, 100],
  lpSpread: [0, 50],
  lpPerDivisionGap: [0, 50],
  demoteLp: [0, 99],
  protectedGames: [0, 20],
  decayLpPerDay: [0, 500],
  searchStart: [10, 2000],
  searchGrowthPerMin: [0, 1000],
  searchMax: [10, 3000],
  acceptS: [5, 120],
  lobbyS: [5, 600],
  joinS: [5, 600],
  startS: [5, 1200],
  heartbeatS: [5, 120],
  longPollS: [0, 50],
  pollMs: [500, 30000],
  reportHoldS: [0, 30],
  confirmMin: [1, 1440],
  abandonH: [1, 48],
  voidUnderS: [0, 1800],
  freeDodges: [0, 20],
  dodgeResetH: [1, 720],
  resetRd: [30, 350],
};

export const SETTING_KEYS = Object.keys(BOUNDS) as (keyof typeof BOUNDS)[];
export const settingBounds = (k: keyof typeof BOUNDS): [number, number] => BOUNDS[k];

export function parseSettings(raw: unknown): RankedSettings {
  const d = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: RankedSettings = { ...DEFAULT_SETTINGS, lockoutMinutes: [...DEFAULT_SETTINGS.lockoutMinutes] };
  for (const k of SETTING_KEYS) {
    const v = d[k];
    const [lo, hi] = BOUNDS[k];
    if (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi) out[k] = v;
  }
  const lock = d.lockoutMinutes;
  if (
    Array.isArray(lock) &&
    lock.length > 0 &&
    lock.length <= 10 &&
    lock.every((m) => typeof m === 'number' && Number.isFinite(m) && m > 0 && m <= 10_080)
  ) {
    out.lockoutMinutes = lock as number[];
  }
  return out;
}

// Validation for the admin form: the list of problems, empty when it's fine.
export function settingsProblems(raw: unknown): string[] {
  const d = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const problems: string[] = [];
  for (const k of SETTING_KEYS) {
    const v = d[k];
    const [lo, hi] = BOUNDS[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi)
      problems.push(`${k} must be ${lo}–${hi}`);
  }
  const lock = d.lockoutMinutes;
  if (!Array.isArray(lock) || lock.length === 0 || !lock.every((m) => typeof m === 'number' && m > 0)) {
    problems.push('lockoutMinutes must be a list of positive minutes');
  }
  return problems;
}
