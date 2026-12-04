// DTOs shared between the ladder server functions (src/server/*-fns.ts) and
// the ladder UI. Plain JSON shapes — dates travel as ISO strings.

import type { MatchReplayView } from './match-replay';
import type { MatchStatsView } from './match-stats';
import type { Mode } from './ladder-modes';
import type { Faction, MmEventType, MmMode, MmStatus, ModMatch } from './mm';

export interface Me {
  playerId: string;
  steamId: string;
  personaName: string;
  avatarUrl: string | null;
  isAdmin: boolean;
  isHost: boolean; // may create tournaments (granted by the admin)
  openMatchId: string | null; // a match in progress/reported/disputed — the header links to it
  tournamentMatches: number; // open matches in running tournaments
}

export interface QueueModeStatus {
  inQueue: boolean;
  queuedSeconds: number | null;
  searchRadius: number | null;
  waiting: number; // everyone in this mode's queue, including you
  needed: number;
}

// One poll answers for every queue at once.
export interface PlayStatus {
  matchId: string | null; // a game in progress: go there instead of queueing
  // A finished game whose result hasn't landed — reported and waiting out the
  // auto-confirm window, or disputed. Worth a nudge, never a block.
  settlingMatchId: string | null;
  queues: Record<Mode, QueueModeStatus>;
  liveGames: number; // matches in progress right now, all modes
  factions: Faction[]; // what the player queues 1v1 as (from their queue entry, else all)
}

export interface QueueCounts {
  waiting: Record<Mode, number>;
  liveGames: number;
}

export type MatchStatus = 'in_progress' | 'reported' | 'completed' | 'disputed' | 'cancelled';

export interface MatchParticipant {
  playerId: string;
  steamId: string;
  personaName: string;
  avatarUrl: string | null;
  team: number;
  ratingBefore: number;
  ratingAfter: number | null;
  ratingDelta: number | null;
  outcome: 'win' | 'loss' | null;
  faction: Faction | null; // assigned on auto matches only
  slot: number | null; // army slot, auto matches only
  launchable: boolean; // mod seen in the menu, a lobby or a replay right now
}

export interface MmEventView {
  type: MmEventType;
  detail: string | null;
  playerId: string;
  personaName: string;
  at: string;
}

export interface MatchView {
  id: string;
  mode: Mode;
  teamSize: number;
  status: MatchStatus;
  mapName: string;
  mapPath: string | null;
  hostPlayerId: string;
  // Auto-launch lifecycle (see src/lib/mm.ts). Manual matches: mmStatus is
  // 'manual' while open; mmReason says why if they fell back from auto.
  mmMode: MmMode;
  mmStatus: MmStatus;
  countdownEndsAt: string | null;
  sessionId: string | null;
  mmReason: string | null;
  mmEvents: MmEventView[];
  // The same match as the mod sees it, for the page to hand over the local
  // bridge (docs/local-bridge.md). Only on a 1v1 the caller is in.
  modMatch: ModMatch | null;
  participants: MatchParticipant[];
  reportedBy: string | null;
  reportedWinnerTeam: number | null;
  autoConfirmAt: string | null;
  cancelWindowEndsAt: string; // free cancel until then; after, both sides must ask
  cancelRequestedByTeam: number | null;
  createdAt: string;
  completedAt: string | null;
  // What LadderReporter uploaded after the game (players opt in), if anything.
  stats: MatchStatsView | null;
  replay: MatchReplayView | null;
}

// A finished game on the Replays page. Spoiler-free by construction: no
// outcome, no ratings, and each team's players in name order, so nothing in
// the row hints at who won.
export interface ReplayListPlayer {
  steamId: string;
  personaName: string;
}

export interface ReplayListRow {
  matchId: string;
  mode: Mode;
  mapName: string;
  completedAt: string;
  teams: ReplayListPlayer[][]; // by team number
  replay: { sizeBytes: number; fileName: string } | null; // ready to download
  hasStats: boolean;
}

export interface ReplayListPage {
  rows: ReplayListRow[];
  hasMore: boolean;
}

export interface LeaderboardRow {
  rank: number;
  steamId: string;
  personaName: string;
  avatarUrl: string | null;
  rating: number;
  gamesPlayed: number;
  wins: number;
  losses: number;
}

export interface RatingSummary {
  rating: number;
  gamesPlayed: number;
  wins: number;
  losses: number;
}

export interface ProfileOpponent {
  steamId: string;
  personaName: string;
}

export interface ProfileMatch {
  matchId: string;
  mode: Mode;
  mapName: string;
  opponents: ProfileOpponent[];
  outcome: 'win' | 'loss';
  ratingAfter: number;
  ratingDelta: number;
  completedAt: string;
  hasStats: boolean;
  hasReplay: boolean;
}

export interface Profile {
  steamId: string;
  personaName: string;
  avatarUrl: string | null;
  ratings: Partial<Record<Mode, RatingSummary>>; // only modes with a row
  tournament: RatingSummary | null; // tournament games (not a queue); null before any
  overall: number | null; // games-weighted across played modes and tournaments; null before any game
  history: ProfileMatch[]; // oldest first, all modes
}

export interface LadderMapRow {
  mode: Mode;
  name: string;
  size: number;
  enabled: boolean;
  path: string | null; // the game's map path; needed before the mod can auto-launch it
}

export interface AdminMatches {
  live: MatchView[]; // in progress, reported or disputed
  recent: MatchView[]; // one page of completed matches, newest first
  recentPage: number; // 0-based
  recentHasMore: boolean;
}

export interface DisputeView {
  matchId: string;
  mode: Mode;
  mapName: string;
  createdAt: string;
  reportedBy: string | null; // persona name
  reportedWinnerTeam: number | null;
  raisedBy: string; // persona name
  reason: string;
  participants: MatchParticipant[];
}
