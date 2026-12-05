// What the tournament server functions return: client-safe shapes only.

import type { EntryStatus, TournamentStatus } from './lifecycle';
import type { MatchState, StageFormat, StageSettings } from './stage';
import type { StandingRow } from './types';

// The page editor's document: plain JSON (structure is the editor's).
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

export interface PlayerRef {
  id: string;
  steamId: string;
  name: string;
  avatarUrl: string | null;
}

export interface TournamentSummary {
  id: string;
  slug: string;
  title: string;
  status: TournamentStatus;
  host: PlayerRef;
  startsAt: string | null;
  finishedAt: string | null;
  players: number; // registered (or playing)
  signupCap: number | null;
  signupsCloseAt: string | null; // new signups stop here; null = open until the status moves on
  formats: StageFormat[];
}

export interface EntryView {
  player: PlayerRef;
  status: EntryStatus;
  signedUpAt: string;
  checkedIn: boolean;
  seed: number | null;
  discordHandle: string | null;
  timezone: string | null;
}

export interface RoundMapView {
  gameNo: number;
  officialMap: string | null;
  mapVersionId: string | null;
  mapName: string | null; // library map's name, for display
}

export interface RoundView {
  side: string;
  round: number;
  bestOf: number;
  deadline: string | null;
  maps: RoundMapView[];
}

export interface MatchView {
  id: string;
  key: string;
  side: string;
  round: number;
  order: number;
  group: number | null;
  a: PlayerRef | null;
  b: PlayerRef | null;
  state: MatchState;
  winnerId: string | null;
  aGames: number;
  bGames: number;
  scheduledAt: string | null;
  deadline: string | null;
}

export interface StageView {
  id: string;
  stageNo: number;
  format: StageFormat;
  settings: StageSettings;
  status: 'pending' | 'seeding' | 'active' | 'complete';
  seeds: string[] | null;
  rounds: RoundView[];
  matches: MatchView[];
  // Final tables (one per group) once the stage is complete.
  tables: string[][];
  // Live standings: one table per group (round robin) or one (Swiss).
  standings: StandingRow[][];
}

export interface PlacementView {
  playerId: string;
  place: number;
  label: string; // "1st", "3rd–4th"
}

export interface TournamentView extends TournamentSummary {
  description: Json | null; // the page editor's document
  bannerUrl: string | null;
  streamUrl: string | null;
  checkinEnabled: boolean;
  checkinOpensAt: string | null;
  checkinClosesAt: string | null;
  stages: StageView[];
  entries: EntryView[];
  placements: PlacementView[]; // final places, once finished
  // For the signed-in viewer.
  me: {
    isDirector: boolean;
    entry: EntryStatus | null;
    checkedIn: boolean;
    canSignUp: boolean;
    needsProfile: boolean; // Discord handle or timezone missing
  } | null;
}

// ---- a match's own page ----------------------------------------------------------

export interface MatchPlayerView extends PlayerRef {
  // Shown to the two players and the director only.
  discordHandle: string | null;
  timezone: string | null;
}

export interface GameView {
  gameNo: number;
  winnerId: string;
  aFaction: string | null;
  bFaction: string | null;
  replay: { status: 'pending' | 'ready'; sizeBytes: number | null; fileName: string | null } | null;
}

export interface ProposalView {
  id: string;
  proposerId: string;
  slots: string[];
  status: 'open' | 'accepted' | 'superseded';
  acceptedSlot: string | null;
  createdAt: string;
}

export interface MessageView {
  id: string;
  author: PlayerRef;
  body: string | null; // null once deleted
  createdAt: string;
  deletedByDirector: boolean;
}

export interface MatchPageView {
  tournament: { id: string; slug: string; title: string; status: TournamentStatus };
  stage: { stageNo: number; format: StageFormat; stages: number };
  match: MatchView;
  roundsInSide: number; // for the round's name ("Semi-finals")
  bestOf: number;
  maps: RoundMapView[];
  a: MatchPlayerView | null;
  b: MatchPlayerView | null;
  games: GameView[]; // as reported (a report waiting on confirmation, or the result)
  reportedBy: string | null;
  reportedAt: string | null;
  autoConfirmAt: string | null;
  decidedBy: 'players' | 'auto' | 'director' | null;
  finalAt: string | null;
  extended: boolean; // the director moved this match's deadline
  // The thread and scheduling: the two players and the director only.
  proposals: ProposalView[];
  messages: MessageView[];
  me: {
    side: 'a' | 'b' | null;
    isDirector: boolean;
    canReport: boolean;
    canConfirm: boolean;
    canDispute: boolean;
    canSchedule: boolean;
    canTalk: boolean;
    canUploadReplays: boolean;
    canDecide: boolean; // director: walkover, double DQ, override, replay
    canExtend: boolean; // director: move the deadline
  };
}

// A player's open tournament matches, for the "your matches" list.
export interface MyMatchView {
  matchId: string;
  tournament: { slug: string; title: string };
  opponent: PlayerRef | null;
  state: MatchState;
  deadline: string | null;
  scheduledAt: string | null;
  // What's waiting on this player: report it, confirm the opponent's report,
  // or answer a time proposal.
  waitingOnMe: 'report' | 'confirm' | 'schedule' | null;
}

// A player's tournaments, for their profile.
export interface TournamentHistoryRow {
  slug: string;
  title: string;
  status: TournamentStatus;
  finishedAt: string | null;
  place: number | null;
  label: string | null;
  players: number;
}

// ---- director tools --------------------------------------------------------------

// What the director can decide about a match: a played result, a win to one
// player without a game (walkover), both players out (double
// disqualification), or the result cleared so the match is played again.
export type DirectorDecision =
  | { kind: 'series'; games: { winner: 'a' | 'b'; aFaction: string | null; bFaction: string | null }[] }
  | { kind: 'walkover'; winner: 'a' | 'b' }
  | { kind: 'double-dq' }
  | { kind: 'replay' };

// A match a decision would undo, as it stands now.
export interface UndoneMatchView {
  matchId: string;
  label: string; // e.g. "Upper bracket · Semifinal"
  a: PlayerRef | null;
  b: PlayerRef | null;
  state: MatchState;
  aGames: number;
  bGames: number;
  winnerId: string | null;
}

// What a decision will do, worked out by applying it and rolling back.
export interface DecisionPreview {
  undone: UndoneMatchView[];
  warnings: string[];
}

// An open match the director should look at.
export interface AttentionView {
  matchId: string;
  label: string;
  a: PlayerRef | null;
  b: PlayerRef | null;
  state: MatchState;
  deadline: string | null;
  extended: boolean;
  scheduledAt: string | null;
  // disputed: the players disagree; overdue: past the deadline;
  // unscheduled: no agreed time or open offer, and under 48 hours to go.
  reason: 'disputed' | 'overdue' | 'unscheduled';
}

// A decided tournament match with at least one replay, for /replays. Like
// the ladder list it doesn't say who won.
export interface TournamentReplayRow {
  matchId: string;
  tournament: { slug: string; title: string };
  label: string; // "Stage 2 · Semi-finals"
  a: PlayerRef;
  b: PlayerRef;
  playedAt: string; // when the result became final
  games: { gameNo: number; mapName: string | null; fileName: string; sizeBytes: number | null }[];
}
