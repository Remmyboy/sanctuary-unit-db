# Ranked v2 — what the game needs to do

This is the contract between Sanctuary: Shattered Sun and SanctuaryDB for the
in-game ranked ladder and the global rating. The site holds the queue, the
matchmaker, ranks, ratings, match history and replays; the game is the only
place a player queues from, and it plays, reports and uploads the match.

It replaces the LadderReporter mod for ranked play. Nothing here needs a mod,
a browser tab or the local bridge.

- **API version:** 1. Every endpoint lives under `/api/v2`. Every response
  carries `"apiVersion": 1`; a breaking change gets a new version and the old
  one keeps answering until builds that use it are below the season minimum.
- **Status:** the site side is built and hidden. It goes live at the start of
  Season 1, a date set on the site's admin page. Before then the endpoints
  answer `403 ranked_not_open` with `opensAt` (see Errors).

Contents: [Rules the game should know](#rules-the-game-should-know) ·
[Authentication](#authentication) · [The ranked loop](#the-ranked-loop) ·
[Endpoints](#endpoints) · [Global rating](#global-rating) ·
[Replays and stats](#replays-and-stats) · [Errors](#errors) ·
[Checklist](#checklist) · [Testing](#testing) · [Phase 2](#phase-2)

---

## Rules the game should know

These are enforced by the site; the game only needs them to show sensible UI.

| Rule             | Value (all are tunable per season on the site)                                                                                                      |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Queue            | 1v1 only. One queue entry per player.                                                                                                               |
| Faction          | Chosen before queueing: `EDA`, `Chosen`, `Guard` or `Random` (the site resolves Random when the match is made).                                     |
| Accept check     | 10 s for both players once a match is found.                                                                                                        |
| Map, slots, host | Picked by the site from the season's map pool.                                                                                                      |
| Same build       | Players are only matched with players on the same `buildId`; builds below the season minimum cannot queue.                                          |
| Placements       | 5 games before a rank is shown.                                                                                                                     |
| Tiers            | Hedgehog → Gimlet → Paladin → Leviathan → Quasar → Babel, each with divisions III, II, I; then **Titan** (no divisions, LP uncapped, ranked by LP). |
| LP               | Roughly +15 to +30 per win, −15 to −30 per loss. 100 LP promotes. A loss at 0 LP demotes (three protected games after reaching a new tier).         |
| Leaving          | Quitting or disconnecting from a started game is a loss.                                                                                            |
| Void             | A game that ends under 2 minutes of game time, or desyncs, is voided: no LP, no rating change.                                                      |
| Dodging          | Declining or missing the accept check, or leaving before the game starts: the first two in 24 h are free, then lockouts of 1, 5, 15, 60 minutes.    |

---

## Authentication

Exactly the flow LadderReporter uses today, with its own identity string.

1. Call `SteamUser.GetAuthTicketForWebApi("sanctuarydb-ranked")`.
2. Hex-encode the ticket and `POST /api/v2/session`.
3. Send the returned token as `Authorization: Bearer <token>` on every other call.
4. On any `401`, mint a new token (step 1) and retry once.

```http
POST /api/v2/session
{ "ticket": "<hex>", "buildId": 21734410, "gameVersion": "0.9.3" }
```

```json
{
  "apiVersion": 1,
  "token": "<64 hex>",
  "steamId": "76561198000000000",
  "name": "Remmy",
  "expiresAt": "2027-03-01T18:00:00.000Z"
}
```

Tokens live 6 hours. The site verifies the ticket with Steam against the
game's App IDs (Playtest 4511930 and the full game 1699050), so no secret is
shipped in the client. Banned accounts get `403`.

---

## The ranked loop

```
 menu ──join──▶ queued ──match found──▶ accept (10 s)
                  ▲                          │ both accept
                  │ other player dodged      ▼
                  └──────────────────── lobby: host creates Steam lobby, posts lobbyId (20 s)
                                             │
                                             ▼
                                       joining: guest joins, posts "joined" (30 s)
                                             │
                                             ▼
                                       launching: both post "started" (60 s)
                                             │
                                             ▼
                                        playing ──game ends──▶ both POST /report
                                                                    │
                                                                    ▼
                                                     completed (LP shown) · disputed · voided
```

While queued, or while a match is anywhere before `playing`, the game polls
`POST /api/v2/ranked/queue {"action":"poll"}` in a loop. The poll is also the
heartbeat: a queue entry with no poll for 15 seconds is dropped. Every poll
returns the full state, so the game never needs to remember what it asked
for; it renders `state` and acts on `match.phase`.

**Polls are long-polls.** Every answer carries a `stateKey`. Send it back as
`since` on the next poll and the server holds the request open until
something changes (a match is found, the opponent accepts, the lobby is
posted, a deadline passes…), then answers at once. If nothing changes it
answers after about 25 seconds with the same `stateKey`, and the game simply
polls again. So the loop is:

1. Poll with the last `stateKey` as `since` (none on the first poll).
2. Act on the answer.
3. Wait `pollMs` (normally 0), then go to 1.

Give the request a client timeout of at least 60 seconds. `pollMs` is the
server's safety valve: if it ever turns holding off, answers come back at
once with `pollMs` set (2000 by default) and the same loop becomes ordinary
timed polling, with no game update needed. A poll without `since` is never
held, so a client that ignores all this still works if it waits `pollMs`
(or 2 seconds when it is 0) between polls. That's far more calls, though:
Vercel bills per call, so please use `since`.

Actions (`join`, `leave`, accept, lobby, events) are never held. The answer
to an action is the new state, with its own `stateKey` and `pollMs`; the next
poll after it can send that `stateKey`.

During `playing` the game stops polling. After the game ends it reports. The
first report usually arrives a moment before the other player's, so while the
match is waiting on the other report the `/report` answer is held for up to
10 seconds and normally comes back already `completed` (or `disputed`). Only
if it is still `reporting` does the game poll
`GET /api/v2/ranked/match/{id}?since=…` the same way until `phase` is
`completed`, `disputed` or `voided`, to show the result screen.

What each side does in each phase:

| `match.phase` | Host (`match.you.isHost`)                                                                                                     | Guest                                                        |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `accept`      | Show the accept prompt with a countdown to `match.deadline`. Post `/accept`.                                                  | Same.                                                        |
| `lobby`       | Create a private Steam lobby with `match.map.path`, set each player's slot and faction from `match.players`, post `/lobby`.   | Wait.                                                        |
| `joining`     | Wait.                                                                                                                         | Join `match.lobbyId`, post `/event {"type":"joined"}`.       |
| `launching`   | Start the game once the guest is in. Post `/event {"type":"started"}` when the simulation begins.                             | Post `/event {"type":"started"}` when the simulation begins. |
| `playing`     | Play. Report at the end.                                                                                                      | Same.                                                        |
| `cancelled`   | Leave any lobby, show `match.reason`, return to the menu. If `state` is `queued` again, the player was put back in the queue. | Same.                                                        |

If anything fails before the simulation starts (the lobby can't be created,
the guest can't join, a load error), post `/event {"type":"failed","detail":"…"}`:
the match is cancelled with no penalty and both players are returned to the
menu. If the **player** backs out (closes the prompt, leaves the lobby), post
`/event {"type":"left"}`: that counts as a dodge.

Timeouts are enforced by the site. A phase that runs out cancels the match
and the player who didn't act takes the dodge (accept), or nobody does
(lobby/join/start timeouts, which are usually network problems).

---

## Endpoints

All bodies and responses are JSON. Every endpoint except `/session`,
`GET /ranked/player/{steamId}` and `GET /ranked/status` needs the bearer token.

### `GET /api/v2/ranked/status` (no auth)

Whether ranked is open, and the season. Cheap; call it when the ranked menu opens.

```json
{
  "apiVersion": 1,
  "open": true,
  "season": {
    "id": 1,
    "name": "Season 1",
    "startsAt": "…",
    "endsAt": "…",
    "minBuild": 21734410,
    "placementGames": 5
  },
  "nextSeason": null,
  "inQueue": 14
}
```

`open` is false between seasons; `nextSeason` then says when the next one starts.

### `GET /api/v2/ranked/me`

The player's rank this season, for the menu.

```json
{
  "apiVersion": 1,
  "season": { "id": 1, "name": "Season 1", "…": "…" },
  "rank": {
    "tier": "leviathan",
    "tierName": "Leviathan",
    "division": 2,
    "label": "Leviathan II",
    "lp": 64,
    "placed": true,
    "placementsLeft": 0,
    "wins": 31,
    "losses": 24,
    "position": 87,
    "protectedGames": 0
  },
  "global": { "rating": 1642, "games": 120, "provisional": false },
  "lockout": null
}
```

`rank` is `null` before the player's first game this season. While
`placed` is false, `tier`/`division`/`lp` are null and `placementsLeft` counts
down. `division` is 3, 2 or 1 (III, II, I) and null in Titan. `lockout`, when
set, is `{ "until": "…", "offenses": 4 }`.

### `POST /api/v2/ranked/queue`

```json
{ "action": "join", "faction": "Random", "buildId": 21734410, "region": "eu" }
{ "action": "leave" }
{ "action": "poll", "since": "3f9a0c1b7d2e4a65" }
```

`region` is optional and free-form (`eu`, `na`, `sa`, `asia`, `oce`, …). It
is collected but not used for matching yet. `buildId` is required on `join`.

Response, to every action:

```json
{
  "apiVersion": 1,
  "state": "idle | queued | match",
  "queue": { "joinedAt": "…", "faction": "Random", "inQueue": 14 },
  "match": null,
  "lockout": null,
  "stateKey": "3f9a0c1b7d2e4a65",
  "pollMs": 0
}
```

`since` is optional; see "The ranked loop" for long-polling. `stateKey`
ignores `queue.inQueue`, which changes too often to be worth waking for.
`queue` is set while `state` is `queued`; `match` (below) while it is `match`.
A join while locked out answers `409 locked_out` with `lockout`. A join from a
build below the minimum answers `409 build_too_old` with `minBuild`.

### The match object

```json
{
  "id": "6f1c…",
  "phase": "accept | lobby | joining | launching | playing | reporting | completed | disputed | voided | cancelled",
  "deadline": "2027-01-10T19:00:10.000Z",
  "map": { "name": "Twin Rivers", "path": "Maps/TwinRivers/TwinRivers.sanmap" },
  "lobbyId": null,
  "you": { "steamId": "7656…", "isHost": true, "accepted": false },
  "players": [
    { "steamId": "7656…", "name": "Remmy", "faction": "EDA", "slot": 1, "accepted": false, "isHost": true },
    {
      "steamId": "7656…",
      "name": "Opponent",
      "faction": "Guard",
      "slot": 2,
      "accepted": true,
      "isHost": false
    }
  ],
  "reason": null,
  "result": null
}
```

- `deadline` is when the current phase times out (null in `playing` and later).
- Factions are always resolved (never `Random`) once the match exists.
  Opponent ranks are deliberately not included: the game should not show them before the game.
- `reason` explains a `cancelled`/`voided` match (`accept_timeout`,
  `declined`, `lobby_timeout`, `join_timeout`, `start_timeout`, `failed`,
  `left`, `too_short`, `desync`, `admin`).
- `result`, once `completed`, is the player's outcome:

```json
{
  "won": true,
  "lpDelta": 22,
  "before": { "label": "Leviathan II", "lp": 84 },
  "after": { "label": "Leviathan I", "lp": 6 },
  "promoted": true,
  "demoted": false,
  "placement": null
}
```

During placements, `lpDelta` is null and `placement` is
`{ "played": 3, "of": 5 }`, or `{ "played": 5, "of": 5, "placedAt": "Paladin I" }` on the last one.

### `POST /api/v2/ranked/match/{id}/accept`

```json
{ "accept": true }
```

→ `{ apiVersion, match }`. `false` declines (a dodge). When both have
accepted, the phase moves to `lobby`.

### `POST /api/v2/ranked/match/{id}/lobby` (host only)

```json
{ "lobbyId": "109775241234567890" }
```

The Steam lobby id the guest should join. → `{ apiVersion, match }`.

### `POST /api/v2/ranked/match/{id}/event`

```json
{ "type": "joined | started | failed | left", "detail": "optional, ≤ 200 chars" }
```

→ `{ apiVersion, match }`. `started` from both players moves the match to `playing`.

### `POST /api/v2/ranked/match/{id}/report`

Both players send this when the game ends, however it ends.

```json
{
  "winnerSteamId": "7656…",
  "durationS": 1834,
  "endReason": "commander_killed | surrender | disconnect | desync | other",
  "checksum": "9f2c…",
  "buildId": 21734410
}
```

- `winnerSteamId` is null only for `desync`.
- `durationS` is **game time** (simulation seconds), not wall-clock.
- `checksum` is the host's simulation-state hash at the sim tick the winner was
  decided, as 32 lowercase hex chars (the x, y, z, w words, 8 hex each). The
  game is host-authoritative and both clients read the hash the host sent with
  that tick, so it is equal on both clients unless the reports describe
  different games (or a report was altered). Matching checksums and winners
  settle the match at once; different checksums send it to an admin as
  `disputed`. Optional, but please send it.
- `endReason` `desync` is only for debug builds that compare hashes on the
  client (`enableDesyncAsserter`); normal builds never send it. It voids the match.
- A player who quits or disconnects should still report from their side if
  the client can (the winner is the opponent). If they can't, the opponent's
  report stands after the 15-minute confirm window.

→ `{ apiVersion, match, stateKey, pollMs }`, held for up to 10 seconds while
the other player's report is outstanding (see "The ranked loop"). How reports
settle:

| Reports                                            | Outcome                                                    |
| -------------------------------------------------- | ---------------------------------------------------------- |
| Both agree on the winner (and checksum, when sent) | `completed` immediately.                                   |
| One report that names the reporter as the loser    | `completed` immediately (a concession is credible).        |
| One report that names the reporter as the winner   | `reporting`; `completed` after 15 min unless contradicted. |
| Winners disagree                                   | `disputed`: an admin decides.                              |
| Checksums differ                                   | `disputed`: an admin decides.                              |
| `endReason` is `desync` (debug builds only)        | `voided` (`desync`).                                       |
| `durationS` under 120                              | `voided` (`too_short`).                                    |
| No report 3 hours after `started`                  | `voided` (`abandoned`).                                    |

### `GET /api/v2/ranked/match/{id}`

`?since=<stateKey>` optional. → `{ apiVersion, match, stateKey, pollMs }`.
Any participant; for the result screen. Long-polls like the queue poll.

### `GET /api/v2/ranked/player/{steamId}` (no auth)

A player's public rank card: `{ apiVersion, steamId, name, rank, global }`,
the same `rank`/`global` shapes as `/me`. For showing ranks in profiles or
after the game.

---

## Global rating

A single rating across every eligible multiplayer game, any mode (1v1, team,
free-for-all). Players see it on the site; the game uses it to balance custom
lobbies. It is separate from ranked LP. Ranked games count toward it
automatically, so the game does not report them here.

### `POST /api/v2/ratings/game`

Every client in an eligible non-ranked game sends this when the game ends.

```json
{
  "gameId": "0f8c7a2e-…",
  "buildId": 21734410,
  "durationS": 1520,
  "teams": [
    { "team": 1, "place": 1, "players": ["7656…a", "7656…b"] },
    { "team": 2, "place": 2, "players": ["7656…c", "7656…d"] }
  ],
  "hasAi": false,
  "gameplayMods": false,
  "victory": "standard"
}
```

- `gameId` is a UUID every client derives the same way: name-based (v5-style,
  SHA-1) from the Steam game-server id of the lobby, which hosts exactly one game.
- `place` is 1 for the winners; for FFA, 1, 2, 3… in finishing order (ties share a place).
- `gameplayMods` is true when any mod that changes gameplay is active. UI-only mods don't count.
- `victory` is the game's victory condition; only `standard` (commander kill) is rated.

The game is rated once **players from at least two different teams** have
sent matching reports. Reports that disagree mean the game is never rated.
Pending games expire unrated after 24 hours.

Eligible means: every slot is a human Steam player, no AI, no gameplay
mods, standard victory, at least 300 seconds of game time, 2–16 players, at
least two teams. The game may skip reporting ineligible games; the site
checks again either way.

→ `{ apiVersion, status: "pending | rated | ineligible | disputed", reason }`.

### `POST /api/v2/ratings/lookup`

For lobby auto-balance: ratings for up to 16 players.

```json
{ "steamIds": ["7656…a", "7656…b"] }
```

```json
{
  "apiVersion": 1,
  "ratings": [
    { "steamId": "7656…a", "rating": 1642, "games": 120, "provisional": false },
    { "steamId": "7656…b", "rating": 1000, "games": 0, "provisional": true }
  ]
}
```

`rating` is a conservative estimate (it rises as the site gets surer of the
player), so balancing on it is safe for new players. Unknown players come back
at 1000 and provisional. The full model is OpenSkill (Weng-Lin), if the game
wants to balance on mu/sigma later; ask and we'll expose them.

---

## Replays and stats

The same upload flow LadderReporter uses today, under the ranked match id.
For ranked games the game **uploads automatically** after reporting. Global-rated
games send no replay.

1. `POST /api/v2/ranked/match/{id}/replay` with
   `{ sizeBytes, sha256, gameVersion, buildId, mapPath, fileName, sidecarBytes }`.
   Answers `{ upload: { url, sidecarUrl }, expiresAt }`, or `{ skip: "stored" }`
   when the other player already uploaded it, or `{ retryAfterS }`.
2. `PUT` the `.sanreplay` to `upload.url` (and the sidecar, if any, to `sidecarUrl`).
3. `POST /api/v2/ranked/match/{id}/replay/done` with `{}`.

Limits: replay 30 MB, sidecar 256 KB, upload URLs valid 2 hours. One replay per
match; the first to reserve wins.

Stats: `POST /api/v2/ranked/match/{id}/stats` with the same JSON document
LadderReporter sends to `/api/mm/match/{id}/stats` today (format 1, ≤ 256 KB).
Both players may send stats; the second copy confirms the first.

---

## Errors

Errors are a 4xx/5xx status with:

```json
{
  "apiVersion": 1,
  "error": "locked_out",
  "message": "Queue locked for 5 minutes after repeated dodges.",
  "…": "…"
}
```

| Status | `error`           | Meaning / extra fields                             |
| ------ | ----------------- | -------------------------------------------------- |
| 400    | `bad_request`     | Body malformed; `message` names the field.         |
| 401    | `unauthorized`    | Token missing or expired: mint a new one.          |
| 403    | `forbidden`       | Banned from ranked, or not a participant.          |
| 403    | `ranked_not_open` | No season running; `opensAt` (may be null).        |
| 404    | `not_found`       | No such match.                                     |
| 409    | `locked_out`      | `lockout: { until, offenses }`.                    |
| 409    | `build_too_old`   | `minBuild`.                                        |
| 409    | `in_match`        | Already in a match; finish it first. `matchId`.    |
| 409    | `wrong_phase`     | The action doesn't fit the match's phase; `match`. |
| 413    | `too_large`       | Upload over the limit.                             |
| 503    | `unavailable`     | Try again after `retryAfterS`.                     |

---

## Checklist

What the game needs to build, in order:

- [ ] Steam web-API ticket with identity `sanctuarydb-ranked`; token cache; re-mint on 401.
- [ ] Ranked menu: `GET /ranked/status` and `/ranked/me`; show season, rank badge, LP, lockout.
- [ ] Faction picker (EDA / Chosen / Guard / Random) and Queue / Leave buttons.
- [ ] Long-poll loop while queued or in setup (send `since`, wait `pollMs`, 60 s timeout); render `state` and `match.phase`.
- [ ] Accept prompt with a 10-second countdown.
- [ ] Host: create a private Steam lobby on the given map with the given slots and factions; post `lobbyId`.
- [ ] Guest: join by `lobbyId`; post `joined`.
- [ ] Both: post `started` when the simulation begins; `failed` or `left` when appropriate.
- [ ] Lock ranked lobbies: no slot, faction, map or settings changes; no observers; no AI.
- [ ] End-of-game report with winner, game-time duration, end reason, and the host's state hash at the deciding tick.
- [ ] Result screen: long-poll the match until it settles; show LP change, promotion/demotion, placement progress.
- [ ] Automatic replay and stats upload after every ranked game.
- [ ] Custom games: derive `gameId` from the lobby's game-server id; every client reports eligible games to `/ratings/game`.
- [ ] Lobby auto-balance using `/ratings/lookup` (optional, but it's what the global rating is for).
- [ ] Send `buildId` everywhere it's asked for.

Agreed with the devs:

- **checksum:** the host's per-tick state hash (a uint4 over every component
  marked `[GenerateDesyncChecks]`), as sent with the tick the winner was
  decided on, as 32 lowercase hex chars (x, y, z, w words, 8 hex each).
- **gameId** (global rating): a name-based UUID (v5-style, SHA-1) derived from
  the Steam game-server id of the lobby, so every client computes the same id.
- **buildId:** Steam's app build id (`SteamApps.GetAppBuildId()`), an increasing
  integer. `0` is an editor/dev build and is only accepted by test servers.
- **Map paths:** `Maps/<Folder>/<Name>.sanmap`.

## Testing

Run a local site with ranked open (from a SanctuaryDB checkout, after `npm install`):

```sh
npm run dev:ranked              # http://localhost:5180/api/v2
```

It starts with an in-memory database (forgotten on stop), a running "Test
season" with no minimum build, the test map pool (The Forge, White Desert,
There Is Time, Two Step Shuffle), and short timers: accept 10 s, lobby 30 s,
join 60 s, start 120 s, void under 10 s of game time, lone-report confirm
1 minute, 20 free dodges.

Test servers also accept a **dev sign-in** instead of a Steam ticket, so two
editors on one Steam account can be two players:

```http
POST /api/v2/session
{ "devSteamId": "76561190000000001", "devName": "Host" }
```

Any 17-digit id works; each id is its own player. It is on only when the
server runs with `RANKED_DEV_LOGIN=1` (which `dev:ranked` sets) and never on a
production deployment; elsewhere it answers `403 forbidden`. Send `buildId: 0`
from the editor.

## Phase 2

Not part of v1, listed so nobody builds against them yet:

- Live spectating: the chunked live-replay upload LadderReporter uses
  (`docs/live-replays.md`) can move under `/api/v2` if the game wants it.
- Region-aware matching using the `region` the game already sends.
- Team ranked queues (2v2, 3v3), on the same tables.
- Map vetoes.
