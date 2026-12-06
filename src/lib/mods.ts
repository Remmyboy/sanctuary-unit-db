// The mod catalogue behind /mods, /gameplay-mods, /balance-patch and the Play page's download card.
//
// Every mod lives in the open-source sanctuary-mods repo and ships as release
// assets there, so the version below is the only thing that moves when one is
// cut — the download URLs, the release-notes links and both pages follow it.
// Keeping it here rather than in a component means the Play page and the mods
// page can never disagree about which version is current.
//
// The copy is a pitch, not a changelog: each feature says what a player gets
// and why they would want it. How a mod is built (which canvas it draws on,
// which hook it uses) and what a release fixed belong in the release notes,
// which are one click away on every card — so when a release lands, bump the
// version, and touch the features only if the mod can now do something new.

export const MODS_REPO = 'https://github.com/Remmyboy/sanctuary-mods';
export const SITE_REPO = 'https://github.com/Remmyboy/sanctuary-unit-db';

/** Every mod in one zip, built by the site's own build from the releases
 *  named in this file (src/lib/mod-bundle.ts) and served as a static file,
 *  so it always holds exactly the versions the page shows. */
export const EVERYTHING_HREF = '/downloads/SanctuaryMods-Everything.zip';

// Where the game reads mods from. The install root moves with the branch and
// the Steam library, so this is the common default rather than a promise.
export const ENGINE_PATH =
  'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Sanctuary Shattered Sun Playtest\\engine';

export interface Feature {
  /** A few words, read on their own when someone skims. */
  title: string;
  /** One or two short sentences on what it does for you. */
  text: string;
}

export interface Mod {
  /** Repo folder and release-tag prefix — `SanctuaryHud`, `EcoManager`. */
  id: string;
  name: string;
  version: string;
  /** The pitch in one line, under the name. */
  tagline: string;
  features: Feature[];
  /** Its keys, in words, if it binds any — worth knowing before you install. */
  keys?: string;
}

// Ordered the way someone new reads them: the manager first, because the
// page's install steps start with it, then the ones you would want in a
// normal game, then the ladder mod, then the tools for watching and recording.
export const MODS: Mod[] = [
  {
    id: 'ModManager',
    name: 'Mod Manager',
    version: '0.17.1',
    tagline:
      'A Mods page in the game menu for switching mods on and off and keeping them up to date, and a Mods panel in the lobby for the host’s gameplay mods.',
    features: [
      {
        title: 'A switch for every mod',
        text: 'Turn any mod on or off from the menu, or mid-match with F8. It takes effect straight away, with no restart.',
      },
      {
        title: 'Updates in one click',
        text: 'A red number on the Mods icon in the main menu says when your SanctuaryDB mods have updates. Click Update, or Update All, and they install and reload on the spot, with your settings kept.',
      },
      {
        title: 'Settings in the game',
        text: 'Every option a mod has, as the game’s own switches and sliders. No config files to edit.',
      },
      {
        title: 'Every other mod is a small drop-in',
        text: 'It brings the loader the rest run on, so each mod after this is a small zip you extract and you’re done.',
      },
      {
        title: 'Gameplay mods, picked by the host',
        text: 'The host switches on the mods for the match in the lobby’s Mods panel, and Start waits until everyone has the same copies. Every lobby starts vanilla, so you can still join anyone.',
      },
      {
        title: 'Spots a bad install',
        text: 'A zip nobody extracted, or a mod one folder too deep, shows up on the Mods page with what’s wrong.',
      },
    ],
    keys: 'F8 opens it, in the menu or mid-match',
  },
  {
    id: 'SanctuaryHud',
    name: 'SanctuaryDB HUD',
    version: '0.22.3',
    tagline:
      'A mini-map, a proper economy readout, reclaim values, build timers, alerts and post-match stats.',
    features: [
      {
        title: 'A mini-map',
        text: 'The one thing the game is missing. Fog where you can’t see, every contact you can, and click or drag to move the camera.',
      },
      {
        title: 'Your economy at a glance',
        text: 'Alloy and energy stored, in, out and net per second, how long until you run dry, how fast your builds really go when you stall, and what a full store is wasting.',
      },
      {
        title: 'See what the wrecks are worth',
        text: 'Hold Left Alt and every wreck on screen shows its reclaim, added up when you zoom out. The economy strip and the match stats count what you’ve reclaimed so far.',
      },
      {
        title: 'Build timers',
        text: 'A countdown under everything you’re building. Orange means you’re stalling it; red means nothing is building it.',
      },
      {
        title: 'Alerts that matter',
        text: 'Your commander under attack, a key structure finished, a player dropping out — with optional voice packs.',
      },
      {
        title: 'Cleaner bottom panels',
        text: 'Only the orders and build options your selection really has, and a unit card you can read at a glance. Stop works, Patrol gets a button and transports get a working Load button, where the game’s own don’t. One switch brings the originals back.',
      },
      {
        title: 'Find your commander',
        text: 'One click on the top-right button selects your commander and snaps the camera to it.',
      },
      {
        title: 'The whole match, afterwards',
        text: 'When the game ends, a stats window for every army: score, resources gathered, spent and wasted, units built, lost and killed, with charts over time.',
      },
      {
        title: 'Quit from the result screen',
        text: 'A Quit button beside the result and the match stats takes you straight back to the menu.',
      },
      {
        title: 'Find the map you want',
        text: 'Search the lobby’s map list by name, and filter it by player count, size and custom maps. Every row shows its players and size.',
      },
      {
        title: 'Every panel your size',
        text: 'Drag the grip in a panel’s corner to resize it: the economy strip, commander, bottom panels or mini-map. Each one remembers its size.',
      },
      {
        title: 'Stats on the unit card',
        text: 'Speed, damage per second and range for the selected unit, or for the build option under your mouse, with a balance mod’s numbers when one is on. Hover a build option to see what it will drain each second and how much build power your builders bring.',
      },
      {
        title: 'Your engineers’ queue',
        text: 'Select engineers and the buildings they have queued show as tiles, like a factory’s. Right-click one to drop it and keep the rest.',
      },
      {
        title: 'Engineers that keep working',
        text: 'Assisting engineers finish the building when its builder dies, then carry on with their own queue. A factory assist ends when the unit is done, and a right-click on an unfinished factory builds it rather than just repairing it.',
      },
      {
        title: 'Optional extras',
        text: 'Cursors that show what a right-click will do, waypoints and rally points you can drag, a build queue you reorder by dragging and a match clock are on from the start, along with the unit stats and engineer queue above. Delete asking for a second press before it blows up your commander, and the engineer orders, are there to switch on.',
      },
    ],
    keys: 'F10 shows and hides it · F2 the mini-map · F3 the match stats',
  },
  {
    id: 'EcoManager',
    name: 'Eco Manager',
    version: '0.9.5',
    tagline: 'See what’s eating your economy, and upgrade extractors without babysitting them.',
    features: [
      {
        title: 'What’s spending your resources',
        text: 'Your biggest builds in progress, alloy on one side and energy on the other, hungriest first. Click to select the builders, right-click to pause them.',
      },
      {
        title: 'Every extractor, by tier',
        text: 'A row of tiles per tier, with the ones mid-upgrade beside them. Click a tile to select that group.',
      },
      {
        title: 'Assist to upgrade',
        text: 'Order an engineer to assist a finished extractor and it starts the upgrade, instead of standing there doing nothing.',
      },
      {
        title: 'Upgrades that don’t stall you',
        text: 'Each upgrade waits, paused, until its engineer actually starts work — so queueing five at once won’t flatten your economy.',
      },
      {
        title: 'Sized to fit',
        text: 'Drag the grip in either panel’s corner to make it bigger or smaller. It stays that size next match.',
      },
    ],
  },
  {
    id: 'IdleEngineers',
    name: 'Idle Engineers',
    version: '0.7.5',
    tagline: 'Never lose track of an engineer or factory with nothing to do.',
    features: [
      {
        title: 'Idle engineers, by tier',
        text: 'A tile for each tech tier with a count on it, and your commander on top. Click one to select that whole group.',
      },
      {
        title: 'Idle factories too',
        text: 'Every factory with an empty queue, underneath. Click the heading to select them all and queue up in one go.',
      },
      {
        title: 'Gone when you don’t need it',
        text: 'It disappears completely when nothing is idle. Put it wherever you like, drag its corner to the size you want, and lock it there.',
      },
    ],
  },
  {
    id: 'BuildHotkeys',
    name: 'Build Hotkeys',
    version: '0.7.1',
    tagline:
      'One key per kind of unit, the same on every faction, and the game’s own keys wherever you want them.',
    features: [
      {
        title: 'Same keys, every faction',
        text: 'E is an engineer, T a tank, W a factory — whoever you’re playing. Press again to step up the tiers.',
      },
      {
        title: 'Familiar to FA players',
        text: 'Follows Zulan’s hotbuild layout, which FA and FAF players already know. Shift queues five, Alt steps back.',
      },
      {
        title: 'Everything within reach',
        text: 'Shields, artillery, air and naval factories, tech centres and walls — everything the stock keys can’t reach.',
      },
      {
        title: 'Always know what you picked',
        text: 'A strip shows what each press chose, and the build buttons relabel themselves with your keys.',
      },
      {
        title: 'Order keys',
        text: 'Pause and repeat-build your selection, and Escape stops your factories, as in FAF. The pause menu can move to a key you won’t hit by accident.',
      },
      {
        title: 'Select every one of those',
        text: 'One key (Ctrl-Shift-A) takes every unit of yours of the types you have selected, across the whole map.',
      },
      {
        title: 'Move any of the game’s keys',
        text: 'Every game action — orders, control groups, camera, chat, game speed — listed with its key. Type a new one, swap two, or unbind it. Take the mod out and the game’s own keys come back exactly.',
      },
      {
        title: 'Extractors snap at any zoom',
        text: 'Place one near a deposit and it snaps on, even zoomed right out. No more pixel-hunting.',
      },
      {
        title: 'Build Spacing on any key',
        text: 'With Build Spacing installed, move its spacing off Shift + scroll to Ctrl or Alt, or step it a tile at a time with your mouse’s side buttons.',
      },
    ],
    keys: 'Every key can be rebound',
  },
  {
    id: 'BuildSpacing',
    name: 'Build Spacing',
    version: '0.3.0',
    tagline: 'Drag out a line of buildings with gaps between them, as wide as you like.',
    features: [
      {
        title: 'Gaps at a scroll',
        text: 'With a building picked, hold Shift and scroll up: every building in the line you drag gets another empty tile between it and the next. Scroll down to close them back up.',
      },
      {
        title: 'Set it once',
        text: 'One spacing for every building and every engineer, kept from match to match, with a small label by the cursor whenever it changes.',
      },
      {
        title: 'Warns before a chain reaction',
        text: 'Pick a power generator, storage or anything else that explodes, and the label turns amber when the gap is too small to keep one going up from taking the next with it.',
      },
      {
        title: 'Only your game',
        text: 'It changes where your own buildings go and nothing else, so nobody else in the lobby needs it.',
      },
      {
        title: 'Your keys, if you prefer',
        text: 'Add Build Hotkeys and the spacing can live on Ctrl or Alt + scroll instead, or on your mouse’s side buttons.',
      },
    ],
    keys: 'Shift + scroll while placing a building, or your own keys with Build Hotkeys',
  },
  {
    id: 'LadderReporter',
    name: 'Ladder Reporter',
    version: '0.6.3',
    tagline: 'Queue for ranked 1v1, 2v2 or 3v3 from the game or the site, and the ladder does the rest.',
    features: [
      {
        title: 'Queue from the game',
        text: 'Ranked 1v1, 2v2 and 3v3 sit on the game’s Play screen with how many are queued. Your queue shows on every menu screen with a button to leave, and you can close the site — the game keeps your place.',
      },
      {
        title: 'Never miss a match',
        text: 'When a match is found the game jumps to the front, plays your notification sound and shows a Windows notification, and tells you who you’re with, who’s hosting and where to start. Each one can be switched off.',
      },
      {
        title: 'Matches start themselves',
        text: 'Get paired with someone who also has it and both games make the lobby, take their seats and start. No hosting, no invites.',
      },
      {
        title: 'Results report themselves',
        text: 'When a ranked 1v1 ends, the result goes straight to the SanctuaryDB ladder.',
      },
      {
        title: 'Your stats and replay on the match page',
        text: 'Switch on uploads and every ranked game’s stats and replay land on its ladder page, for anyone to look through or download. Off until you choose.',
      },
      {
        title: 'Stream your games live',
        text: 'Switch on streaming and the game you’re playing shows up on the Live page while it runs. Anyone can watch it in their own game, three minutes behind. Off until you choose.',
      },
      {
        title: 'Nothing to set up',
        text: 'Install it and play ranked. It only ever touches two-player Steam lobbies that match an open ladder game.',
      },
    ],
  },
  {
    id: 'ReplayManager',
    name: 'Replay Manager',
    version: '0.5.4',
    tagline: 'Watch replays properly: any player’s view, no fog, every economy.',
    features: [
      {
        title: 'Any seat, no fog',
        text: 'Watch through any player’s eyes, or every army at once with the fog lifted.',
      },
      {
        title: 'Compare economies',
        text: 'Every army’s economy side by side, with whole-game totals, so you can see where it was won. Click a column to sort by it.',
      },
      {
        title: 'Full playback control',
        text: 'Pause, 0.25× to 16×, skip ahead a minute, restart. Or hide the timeline, so you can’t tell when it ends.',
      },
    ],
    keys: 'F7 shows and hides the panel',
  },
  {
    id: 'CameraUtilities',
    name: 'Camera Utilities',
    version: '0.2.3',
    tagline: 'A clean picture for screenshots, videos and casting.',
    features: [
      {
        title: 'Strip the screen bare',
        text: 'Switch off icons, range rings, order lines, planned buildings, health bars or the whole HUD, one at a time.',
      },
      {
        title: 'Icons only when you’re zoomed out',
        text: 'Strategic icons can stay for the wide view and drop away as you dive in for the close-up.',
      },
      {
        title: 'See the whole battle',
        text: 'Units stay drawn much further out, so a wide shot shows the armies instead of a sea of icons.',
      },
      {
        title: 'Change it mid-shot',
        text: 'Every switch is on a small in-game panel, so you never have to leave the match. It stays up even with the whole HUD switched off.',
      },
    ],
    keys: 'F4 opens the panel',
  },
];

const byId = new Map(MODS.map((m) => [m.id, m]));

/** The current entry for a mod, by repo id. Throws rather than returning
 *  undefined: every caller names a mod that is in the list above, so a typo
 *  should blow up in the first render rather than emit a dead download link. */
export function mod(id: string): Mod {
  const found = byId.get(id);
  if (!found) throw new Error(`Unknown mod: ${id}`);
  return found;
}

export const releaseTag = (m: Mod): string => `${m.id}-${m.version}`;

export const releaseNotes = (m: Mod): string => `${MODS_REPO}/releases/tag/${releaseTag(m)}`;

export const sourceHref = (m: Mod): string => `${MODS_REPO}/tree/main/${m.id}`;

/** Self-contained: the mod plus BepInEx and the loader it runs on. Only the
 *  Mod Manager's is offered — it's the one base install, and the loader has
 *  no release of its own any more; it ships inside this zip. Other mods
 *  stopped shipping a Standalone with Mod Manager 0.7.0, and their older ones
 *  each carry a copy of the loader that would downgrade it if extracted
 *  after the manager. */
export const standaloneHref = (m: Mod): string =>
  `${MODS_REPO}/releases/download/${releaseTag(m)}/${releaseTag(m)}-Standalone.zip`;

/** Just the mod itself, for an install that already has the Mod Manager —
 *  zipped as a folder so it drops into the same place as everything else.
 *  The Mod Manager has one too (the manager and the loader, without
 *  BepInEx), but nothing here offers it: the manager is what you start from,
 *  so its link is always the Standalone. */
export const managerHref = (m: Mod): string =>
  `${MODS_REPO}/releases/download/${releaseTag(m)}/${releaseTag(m)}-ModManager.zip`;

/** Gameplay mods change the match itself, so they aren't UI mods: the lobby
 *  host switches one on and everyone playing needs the same copy. They stay
 *  out of MODS, and so out of the everything zip, which is the set you can
 *  just switch on; /gameplay-mods lists them, with how each one plays.
 *
 *  Zone Control is played on its own map. Its download normally carries the
 *  map too, but 0.5.2 shipped without it (see zoneControlHref). */
export const ZONE_CONTROL: Mod = {
  id: 'ZoneControl',
  name: 'Zone Control',
  version: '0.5.2',
  tagline:
    'Forged Alliance’s Zone Control: no commanders, no building — every zone you hold sends you units.',
  features: [
    {
      title: 'Take the map zone by zone',
      text: 'Destroy a zone’s turret, then hold it with more units than anyone else. Lose every zone and you’re out.',
    },
    {
      title: 'Kills buy power',
      text: 'Levels bring better units, T4 heroes and artillery in your base; money buys upgrades and kamikazes.',
    },
  ],
};

export const ZONE_CONTROL_MAP = 'Zone Control for FAF 8P V2';

/** Normally the -WithMap.zip (mod and map in one, laid out for `engine`).
 *  0.5.2, for the 24 November 2026 game update, ships the mod alone: the
 *  map's install folder moved and the converted map isn't checked against it
 *  yet. When a release carries a -WithMap.zip again, switch back to it (and
 *  the label, the set-up step on /gameplay-mods and the e2e pin). */
const zoneControlHref = (): string => managerHref(ZONE_CONTROL);

/** Phantom-X is Lua only, with no map: its release's -ModManager.zip is the
 *  whole download, and it plays on any map. Its panel is drawn by the Mod API,
 *  and since 0.2.1 its host side runs on the API's Lua helpers. Since game
 *  0.0.1.21.1 (11 October 2026) every gameplay mod needs Mod Manager 0.17.0:
 *  0.16.0's lobby code reads a list the new lobby no longer has. */
export const PHANTOM_X: Mod = {
  id: 'PhantomX',
  name: 'Phantom-X',
  version: '0.2.3',
  tagline:
    'Supreme Commander’s Phantom-X: everyone starts allied, until some of you secretly become phantoms.',
  features: [
    {
      title: 'Trust nobody',
      text: 'A few minutes in, phantoms are chosen in secret and fed a share of everyone else’s income. The last one standing wins.',
    },
    {
      title: 'Hunt them down',
      text: 'The innocents win by killing every phantom. Paladins hunt with a smaller bonus, which a phantom can pay to take away.',
    },
    {
      title: 'Alliances on a panel',
      text: 'Break or offer alliances, vote, volunteer and mark suspects from one panel, with notices when roles are revealed.',
    },
    {
      title: 'The whole story in the replay',
      text: 'Watch the match back and the panel shows everyone’s role, with a switch to keep the spoilers hidden.',
    },
    {
      title: 'Set it up your way',
      text: 'How many phantoms, when they’re picked, their bonus, paladins and reveals: 13 lobby options, with the original’s defaults.',
    },
    {
      title: 'Any map, three or more',
      text: 'Best with three or more players. AIs stay allied until someone breaks with them.',
    },
  ],
};

/** Unit Restrictions is Lua only too, with no map. Its unit picker in the
 *  lobby is the Mod API's, which is why it needs Mod Manager 0.12.0. */
export const UNIT_RESTRICTIONS: Mod = {
  id: 'UnitRestrictions',
  name: 'Unit Restrictions',
  version: '0.1.2',
  tagline: 'Take units out of the match: a whole section like air, or just one faction’s tank.',
  features: [
    {
      title: 'Switch off a whole section',
      text: 'No land, no air, no naval or no experimentals, one switch each. Engineers and commanders always stay, and so do the factories that build them.',
    },
    {
      title: 'Pick units from a grid',
      text: 'A column per faction and a row per kind of unit. Restrict just the EDA Puma, every T1 tank, or a whole faction or tech level in one click.',
    },
    {
      title: 'Everyone sees the list',
      text: 'Other players open the same grid in the lobby, so nobody finds out mid-match that their favourite unit is gone.',
    },
    {
      title: 'Gone from every build menu',
      text: 'Restricted units can’t be built, and the host turns one down if anything queues it anyway, AI included.',
    },
  ],
};

/** Remmy's Balance Patch is Lua only too: its release's -ModManager.zip is
 *  the whole download, and it needs Mod Manager 0.17.0. Unlike the modes
 *  above it changes the units rather than the rules, so it has a page of its
 *  own, /balance-patch, listing every change against the game, and the unit
 *  database can show its numbers. The version here must match
 *  src/lib/balance-patch.json, the change list the site was built from
 *  (`npm run balance-patch`); a test checks they agree. The features compare
 *  with the game, not with the last release: (150) means the game's 150. */
export const BALANCE_PATCH: Mod = {
  id: 'BalancePatch',
  name: 'Remmy’s Balance Patch',
  version: '0.2.9',
  tagline:
    'A community balance pass for Sanctuary: a faster, map-driven early game, artillery and commanders’ missiles that hit moving targets, shields that stop aircraft, and fixes for units that shot the ground.',
  features: [
    {
      title: 'An economy built on the map',
      text: 'Commanders make 3 alloy and 30 energy a second (the game’s 5 and 50) and start with full storage, so income comes from taking the map. Extractors make 1 / 5 / 15 alloy (1 / 4 / 10), T1 and T2 generators 20 / 600 energy (10 / 300), and T3 ones cost 2,800 alloy (5,000).',
    },
    {
      title: 'Paced for 256 and 512 maps',
      text: 'Numbers chosen in an economy simulation that follows the game’s own rules: a 256 map over in 5–15 minutes, a 512 in 20–30, and nobody on T2 before about 7. Factories cost 200 alloy (150); the T2 upgrade 1,000 (500) over 90 s (80) and T3 4,000 (2,000).',
    },
    {
      title: 'T4s that end games',
      text: '10,000–25,000 alloy (the game’s 3,400–11,100), priced against T3 tanks with splash and range counted, so one is strong without outclassing an army its cost. Most move at 2.25–3 (2), never faster than a T3 tank, and the Centaur’s railgun reaches 80 (40).',
    },
    {
      title: 'T3 tanks that keep up',
      text: 'The Kodiak, Glaive and Auger cost 30% less and move at 3.3 like a T1 tank (2.5–2.7), with guns that track much faster. The Guardian Nitro is quicker still, at 4.5, with 3,000 health (2,250).',
    },
    {
      title: 'Shots that hit moving targets',
      text: 'Artillery and the EDA and Guardian commanders’ missiles aim where a target is going, not where it was.',
    },
    {
      title: 'Air paid for in energy',
      text: 'T1–T3 aircraft cost 40 energy per alloy (20, the Chosen ones 10), so air is built from your base while land is built from the map. Otherwise air plays as the game has it.',
    },
    {
      title: 'Shields with a price',
      text: 'T2 shields cost 300 alloy for 6,000 strength (150 for 10,000) and T3 ones 1,000 for 15,000 (600 for 20,000), and both take twice the energy to run.',
    },
    {
      title: 'Point defences worth building',
      text: 'T2 point defences have 3,000–3,800 health (2,000) and 1.5–1.9× the damage. The Chosen T3 one hits 2.2× as hard, with 7,000 health (6,500).',
    },
    {
      title: 'Reclaim worth fighting over',
      text: 'Wrecks reclaim three times as fast and last 6 minutes (3), so a won fight pays for the next one.',
    },
    {
      title: 'Radar at a price',
      text: 'T2 radar runs on 250 energy a second (150). T3 radar costs 2,800 alloy and 1,400 energy a second (700 and 350), and the EDA and Chosen ones see 750 and 850 (450 and 550).',
    },
    {
      title: 'Late-game economy at a late-game price',
      text: 'Alloy Furnaces run on 2,000 energy a second (1,000), and the Guardian Crucible costs three times as much (150,000 alloy), with a death blast of 50,000 damage out to 40.',
    },
    {
      title: 'Raids that work',
      text: 'Engineers have less than half their health. Land and naval units cost 6 energy per alloy (10).',
    },
    {
      title: 'T2 beats its cost in T1',
      text: 'The Chosen Jager toned down, the other T2 raiders brought up, and the three T1 tanks and T1 artillery brought level.',
    },
    {
      title: 'Bugs fixed',
      text: 'One broken bomber no longer freezes other units’ targeting, aircraft can’t fire from inside a shield at what it covers, and the Chosen T2 point defence stops shooting the ground.',
    },
    {
      title: 'Every section is a switch',
      text: 'Six lobby options, all on by default. The host can turn off any part of the patch, from the economy to the fixes.',
    },
  ],
};

/** Every gameplay mod on /gameplay-mods, in the order shown. */
export const GAMEPLAY_MODS: { mod: Mod; href: string; label: string }[] = [
  { mod: ZONE_CONTROL, href: zoneControlHref(), label: 'Download' },
  { mod: PHANTOM_X, href: managerHref(PHANTOM_X), label: 'Download' },
  { mod: UNIT_RESTRICTIONS, href: managerHref(UNIT_RESTRICTIONS), label: 'Download' },
  { mod: BALANCE_PATCH, href: managerHref(BALANCE_PATCH), label: 'Download' },
];
