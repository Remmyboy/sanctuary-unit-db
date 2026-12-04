// What the tournament server functions return: client-safe shapes only.

import type { EntryStatus, TournamentStatus } from './lifecycle';
import type { MatchState, StageFormat, StageSettings } from './stage';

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
  players: number; // registered (or playing)
  signupCap: number | null;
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
  // For the signed-in viewer.
  me: {
    isDirector: boolean;
    entry: EntryStatus | null;
    checkedIn: boolean;
    canSignUp: boolean;
    needsProfile: boolean; // Discord handle or timezone missing
  } | null;
}
