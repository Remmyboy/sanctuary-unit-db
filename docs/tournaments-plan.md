# Tournaments — plan

Status: agreed design, not yet built. Decided 2026-12-04.

A tournament module that runs without any mod: players sign in with Steam,
arrange their own match times, play manually and report results by hand.

## What it reuses

Steam OpenID sign-in (`src/server/steam.ts`, `session.ts`), Postgres
migrations (`supabase/migrations`), private R2 storage with presigned
uploads/downloads (`src/server/storage.ts`, `match-uploads.ts`), the Elo SQL
(`apply_match_result`) and its reference (`src/lib/elo.ts`), the admin
reversal pattern (`0007_admin_delete.sql`), and the OG unfurl pipeline.

## Roles

- **Host** — a site-wide flag (`players.is_host`) granted by the site admin.
  No co-hosts. A host has full power over their own tournaments, including
  over matches they play in themselves. In anyone else's tournament they are
  an ordinary player.
- **Site admin** — can ban a player site-wide (no signing up, posting in
  match threads or hosting) and delete anything.
- **Director moderation** — within their own tournaments: delete messages,
  remove players.

## Lifecycle

`draft → signups → check-in (optional) → seeding → active → finished`, plus
`cancelled` from any state.

- **Draft**: visible only to its host; the only state that can be deleted.
  After draft, only cancel.
- **Seeding**: players ordered by rating (overall rating; unrated players
  last). The director can reorder and save as many times as needed. Confirming
  builds stage 1 and opens its matches. The advertised start time is
  information only: nothing starts automatically.
- **Finished**: read-only and public forever, under a "Past" tab on
  `/tournaments`.

## Formats and stages

A tournament has one or more **stages**, each one of:

- **Single elimination**: optional 3rd-place match (off by default).
- **Double elimination**: grand final reset on by default.
- **Round robin**: N groups. All matches open at once with one deadline for
  the stage. Ranked by match wins, then head-to-head, then game difference.
- **Swiss**: round by round, since pairings need the previous results.
  Players are paired within the same score, with no rematches; the
  lowest-ranked player gets a bye when the count is odd. Ties break on
  Buchholz (the sum of opponents' scores). Rounds default to
  ⌈log₂(players)⌉.

All of these are fixed standard rules with nothing configurable in v1. Byes
fill elimination brackets whose player count isn't a power of 2.

**Advancing between stages**: the top N players per group go through, with
cross-group seeding (1st place in group A plays 2nd place in group B). The
director presses "advance" and can reorder the seeding before confirming.

**Best-of and maps** are set per round, with a tournament-wide default.
Each round has an ordered map list with exactly one map per game: a Bo3
needs exactly 3 maps.

## Signups

- Steam login required, plus a Discord handle and an IANA timezone (both
  required).
- Optional cap, with a waitlist. When someone withdraws during signups, the
  first waitlisted player moves up automatically.
- **No playtest ownership check** (decided after the probe below showed Steam
  can't see the playtest for most real players). Directors remove anyone
  suspicious by hand. Could be revisited later, using ladder history as proof.
- **Check-in** is optional, in a window the director sets. Waitlisted players
  can check in too. When it closes, no-shows are dropped and their spots go
  to checked-in waitlisted players in signup order. The director can add or
  remove players by hand at any point before start.
- Players can withdraw themselves before the start. Once it's active, only
  the director can remove anyone.

## Matches

- An elimination match opens as soon as both players are known. Each round
  has a fixed deadline date that the director can edit. Round robin opens
  everything at once; Swiss runs in lockstep.
- **Scheduling**: either player proposes 1–5 time slots; the other accepts
  one or counter-proposes. An agreed time can be moved by a new proposal the
  other player accepts. Times are stored in UTC and shown in the viewer's
  local time, the opponent's local time, and as a countdown. Matches with no
  proposals 48 hours before the deadline are flagged to the director.
- **Contact**: each match has a message thread, and both players' Discord
  handles are shown.
- **Reporting**: one player submits the whole series: each game's winner,
  each player's faction (optional), and a replay per game (optional, with a
  prompt if any are missing). The score is worked out from the games. The
  opponent confirms or disputes; the report is accepted automatically after
  24 hours. Replays can be added later, even after confirmation.
- **Rating**: a `tournament` row in `player_ratings`, updated per game. It
  is not a queue. The overall rating (`overallRating()`) includes it
  automatically. Forfeits and walkovers never change ratings.
- **Replays** are listed on `/replays`, tagged with the tournament, and are
  public once the match is confirmed.
- Notifications are on-site only (a "your matches" badge). A Discord webhook
  can come later.

## Director tools

- **Overdue dashboard**: the director decides each overdue match: a win to
  either player, a double disqualification, or extending the deadline.
  Built as a "Needs attention" queue on the manage page: disputes, overdue
  matches, and matches with no agreed time or offer 48 hours before their
  deadline. An extension is per match (`tournament_matches.extended_to`).
  A played match can also be sent back to be played again.
- **Overrides**: changing a result resets the later matches that depended on
  it and reverses their rating changes. The director sees the list of what
  will be undone before confirming. In round robin and Swiss, the director
  is warned that later pairings were based on the old result.
- **Removing a player**: their elimination match becomes a walkover, their
  round robin games are forfeited, and Swiss drops them from future
  pairings.

## Host content

- **Page editor**: a visual rich-text editor (headings, bold/italic, lists,
  links), a banner image, and inline images, plus a tournament-level Stream
  link field. It is stored as structured JSON and rendered through an
  allowlist, never as raw HTML. No markdown, no embeds, no prizes block
  (hosts write prizes into the description).
- **Map library**: shared by all hosts. Hosts upload maps as zip files with a
  contents check, about a 50 MB cap, stored in R2. The uploader can edit or
  hide their maps; the admin can remove any. A map in use can only be
  hidden, not deleted. Re-uploading creates a new version, and tournaments
  keep the version they picked.
- **Public page**: title, banner, description and rules, start date, format
  summary, bracket or standings, schedule, results with replays, and a signup
  button. Unfurls in Discord.
- **Player profiles** gain a tournament history with placements (1st, 2nd,
  3rd–4th, 5th–8th, ...) and a trophy for the top 3.

## Delivery

One branch. Everything stays hidden behind the host flag until it's complete.

1. ~~**Steam playtest probe**~~: done. The check was dropped; see "Probe results".
2. ✅ **Bracket engine**: pure TypeScript, written test-first. All four
   formats, stages, byes, resets and tiebreaks.
3. ✅ **Database schema and server functions**: hosts, lifecycle, signups,
   waitlist, check-in, bans, the `tournament` rating.
4. ✅ **Host UI**: create and edit, page editor, map library, seeding.
5. ✅ **Player-facing pages**: public page, bracket and standings, match pages
   with scheduling and the thread, reporting with replays, profile history.
6. ✅ **Director tools**: overdue dashboard, cascading overrides, removals and
   moderation.

## Probe results

Run 2026-12-04, read-only, against 25 players who have each played a
completed ladder match. Every one of them has run the game, so each should
pass a working ownership check. Endpoints tried with the site's
`STEAM_API_KEY`:

| Endpoint                                                       | Lists Sanctuary (4511930 / 1699050)                                   |
| -------------------------------------------------------------- | --------------------------------------------------------------------- |
| `IPlayerService/GetOwnedGames` (with free games and free subs) | **1 / 25** (17 libraries visible)                                     |
| `IPlayerService/GetRecentlyPlayedGames` (last 2 weeks)         | **7 / 25** (16 visible)                                               |
| `ISteamUserStats/GetPlayerAchievements`, `GetUserStatsForGame` | 0. Both answer 400, because the playtest has no stats or achievements |
| Owned or recent combined                                       | **7 / 25 (28%)**                                                      |

Conclusions:

- **A positive result is real proof; a negative means nothing.** About 72% of
  genuine players fail every check. The owned-games list almost never
  includes the playtest, even on public profiles, and "recently played" only
  covers the last two weeks.
- So a failed check must **not** flag a player as suspicious, or nearly
  everyone would be flagged. Treat ✓ as a badge only.
- Check both endpoints at signup, and re-check unverified players
  opportunistically (for example on later sign-ins), since
  "recently played" changes over time.
- The only reliable proof today is the mod's Steam login ticket
  (`verifyWebApiTicket`). Ladder history could count as a ✓ without making
  the mod a requirement.

Probe scripts were throwaway and are not in the repo.
