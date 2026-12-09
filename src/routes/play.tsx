// The queue hub: every mode's queue with live counts, your open match if you
// have one, and the reporter mod. The live status comes from the app-wide
// queue watch (src/lib/queue-watch.ts), which polls only while you're
// queued; before that the counts come from the CDN-cached public endpoint,
// shared by every viewer, and the game on this PC is read over the local
// bridge (src/lib/mod-bridge.ts) for free. When that game can queue
// (LadderReporter 0.6+) the Queue and Leave buttons go to the game, which
// then holds the queue itself: the tab can close and the match still
// launches. Degrades to counts-only when
// signed out, and to "unreachable" when there's no backend (the static e2e
// build).

import { useEffect, useRef, useState } from 'react';
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router';
import { AlertSettings } from '../components/AlertSettings';
import { HeadStat, PageHead } from '../components/PageHead';
import { QueueCard } from '../components/QueueCard';
import { ReporterCard } from '../components/ReporterCard';
import { loadMe } from '../lib/auth';
import { signInHref } from '../lib/return-to';
import { MODES, type Mode } from '../lib/ladder-modes';
import { primeAudio } from '../lib/match-alert';
import { FACTIONS, isFaction, type Faction } from '../lib/mm';
import { bridgeSignal, pushQueue, useModBridge, watchBridge } from '../lib/mod-bridge';
import { fetchQueueCounts } from '../lib/queue-counts';
import { applyStatus, isQueued, markJoining, refreshQueue, useQueueState } from '../lib/queue-watch';
import { useVisiblePoll } from '../lib/use-visible-poll';
import { queueJoin, queueLeave } from '../server/queue-fns';
import { rankedStatus } from '../server/ranked-fns';
import type { Me, PlayStatus, QueueCounts } from '../lib/ladder-types';

// The public counts are served from a 30 s CDN cache (a further 90 s stale);
// every open tab asking once a minute keeps that copy warm between them,
// and a lone tab costs one function call a minute.
const COUNTS_MS = 60_000;

// How long a click handed to the game may take to show up in its queue: the
// game's next frame, one site round trip and a bridge probe.
const GAME_ACK_MS = 15_000;

// Factions you'll accept in an auto-launched 1v1, remembered per browser.
const FACTIONS_KEY = 'sdb.factions';

function loadFactions(): Faction[] {
  try {
    const raw = localStorage.getItem(FACTIONS_KEY);
    const picked = raw ? (JSON.parse(raw) as unknown[]).filter(isFaction) : [];
    return picked.length > 0 ? [...new Set(picked)] : [...FACTIONS];
  } catch {
    return [...FACTIONS];
  }
}

function saveFactions(f: Faction[]): void {
  try {
    localStorage.setItem(FACTIONS_KEY, JSON.stringify(f));
  } catch {
    // Blocked storage: the choice still applies to this visit.
  }
}

export const Route = createFileRoute('/play')({
  ssr: false,
  head: () => ({
    meta: [
      { title: 'Play — SanctuaryDB' },
      { name: 'description', content: 'Queue for ranked 1v1, 2v2 and 3v3 in Sanctuary: Shattered Sun.' },
    ],
  }),
  component: PlayPage,
});

function PlayPage() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const { status, fetchedAt, joinedAt } = useQueueState();
  const bridge = useModBridge();
  const [counts, setCounts] = useState<QueueCounts | null>(null);
  const [busy, setBusy] = useState<Mode | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A Queue or Leave click handed to the game, until its queue shows it.
  const [pending, setPending] = useState<{ mode: Mode; inQueue: boolean } | null>(null);
  const [factions, setFactions] = useState<Faction[]>(loadFactions);
  // After ranked v2's cutover this page only explains where ranked went.
  const [rankedMoved, setRankedMoved] = useState(false);
  useEffect(() => {
    let live = true;
    rankedStatus()
      .then((s) => live && setRankedMoved(s.launched))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  const navigate = useNavigate();
  const alive = useRef(true);
  // The answer already in hand when this page opened: the redirect below
  // waits for a newer one.
  const cached = useRef(fetchedAt);

  useEffect(() => {
    alive.current = true;
    loadMe().then((m) => alive.current && setMe(m));
    return () => {
      alive.current = false;
    };
  }, []);

  // The game on this PC, watched for as long as this page is open so the
  // auto-launch line is right before you click, not after.
  useEffect(() => watchBridge(), []);

  // The public counts, for everyone. A queued player's own poll carries
  // fresher ones and wins below. A hidden tab doesn't ask — nobody is
  // looking, and an idle tab left open must cost nothing — and asks the
  // moment it is shown again.
  useVisiblePoll((live) => void fetchQueueCounts().then((c) => live() && c && setCounts(c)), COUNTS_MS);

  // Signed in: one answer now, so an open match or a queue from another tab
  // shows up. The shared watch keeps polling only if that answer says we're
  // queued.
  useEffect(() => {
    if (me) refreshQueue();
  }, [me]);

  // An open match is the only thing that matters here: go straight to it,
  // whether it just formed or it's one from earlier. You can't queue with
  // one open anyway, and the match room links back here once it's done.
  // (The banner handles the alert for a match that formed from a queue.)
  //
  // Only ever on an answer that arrived since this page opened. The shared
  // status is a cache, and nothing polls it while you are in a match, so
  // coming here from the room of the game you just finished it still names
  // that match for a moment — redirecting on that is what sent "Play again"
  // straight back into the game you had just played.
  useEffect(() => {
    if (fetchedAt !== cached.current && status?.matchId) {
      void navigate({ to: '/ladder/match/$matchId', params: { matchId: status.matchId }, replace: true });
    }
  }, [status?.matchId, fetchedAt, navigate]);

  const act = async (mode: Mode, fn: () => Promise<PlayStatus>) => {
    setBusy(mode);
    setError(null);
    try {
      applyStatus(await fn());
    } catch (e) {
      const msg = (e as Error | null)?.message ?? '';
      if (alive.current)
        setError(/moved into the game/.test(msg) ? msg : 'Something went wrong — try again.');
    } finally {
      if (alive.current) setBusy(null);
    }
  };

  // The click is done once the game's queue (as this page sees it) agrees,
  // or given up on after a while.
  const done = !!pending && status?.queues[pending.mode].inQueue === pending.inQueue;
  useEffect(() => {
    if (!pending) return;
    const t = setTimeout(
      () => {
        setPending(null);
        setBusy(null);
        if (!done)
          setError("Your game didn't confirm that — check it's still in the main menu, then try again.");
      },
      done ? 0 : GAME_ACK_MS,
    );
    return () => clearTimeout(t);
  }, [pending, done]);

  // The game on this PC queues for this account itself.
  const viaGame = !!me && !!bridge.status?.canQueue && bridge.status.steamId === me.steamId;

  const actViaGame = async (mode: Mode, inQueue: boolean) => {
    setBusy(mode);
    setError(null);
    const ok = await pushQueue(inQueue ? { join: [mode], factions } : { leave: [mode] });
    if (!alive.current) return;
    if (ok) {
      setPending({ mode, inQueue });
    } else {
      setBusy(null);
      setError("Couldn't reach your game — try again.");
    }
  };

  const signedIn = !!me;
  const blocked = !!status?.matchId;
  // While queued the status poll is the freshest word on the counts; idle,
  // the shared public copy is.
  const live = status !== null && isQueued(status);
  const liveGames = live ? status.liveGames : (counts?.liveGames ?? status?.liveGames ?? null);

  return (
    <>
      <PageHead
        art="play"
        eyebrow="Multiplayer"
        title="Play Ranked"
        aside={liveGames !== null && <HeadStat value={liveGames} label="Games live" colour="var(--good)" />}
      >
        Queue for ranked 1v1, 2v2 or 3v3 against players near your rating. Every mode keeps its own rating,
        and you can wait in several queues at once.
      </PageHead>
      <div className="toolbar">
        <span className="toolbar-summary">
          Play ranked
          {liveGames !== null &&
            ` · ${liveGames === 0 ? 'no games live right now' : `${liveGames} game${liveGames === 1 ? '' : 's'} live now`}`}
        </span>
      </div>
      <main className="play">
        {rankedMoved && (
          <p className="ranked-preview">
            Ranked has moved into the game: queue from the Ranked menu in Sanctuary. Standings, matches and
            replays are on the <Link to="/ranked">Ranked</Link> page; the queues below are closed.
          </p>
        )}
        {me === null && (
          <div className="queue-widget play-signin">
            <p className="dim">
              Sign in with your Steam account to queue. Every mode has its own rating, starting at 1000 and
              settling in over your first ten games — and you can wait in several queues at once.
            </p>
            <a className="steam-signin big" href={signInHref()}>
              Sign in through Steam
            </a>
          </div>
        )}

        {status?.settlingMatchId && (
          <p className="queue-widget play-settling">
            Your last game's result hasn't landed yet — queue away, and{' '}
            <Link to="/ladder/match/$matchId" params={{ matchId: status.settlingMatchId }}>
              confirm or dispute it
            </Link>{' '}
            when you get a moment.
          </p>
        )}

        <div className="queue-grid">
          {MODES.map((mode) => (
            <QueueCard
              key={mode}
              mode={mode}
              status={status?.queues[mode] ?? null}
              joinedAtMs={joinedAt[mode]}
              waiting={
                live
                  ? status.queues[mode].waiting
                  : (counts?.waiting[mode] ?? status?.queues[mode].waiting ?? null)
              }
              signedIn={signedIn}
              blocked={blocked || rankedMoved}
              busy={busy === mode}
              factions={factions}
              bridge={bridge}
              onFactions={(f) => {
                setFactions(f);
                saveFactions(f);
              }}
              onJoin={() => {
                // Inside the click, so the browser lets the ding play later.
                primeAudio();
                // The join itself may complete the match (someone waiting).
                markJoining();
                if (viaGame) void actViaGame(mode, true);
                else void act(mode, () => queueJoin({ data: { mode, factions, mod: bridgeSignal() } }));
              }}
              onLeave={() =>
                viaGame ? actViaGame(mode, false) : act(mode, () => queueLeave({ data: { mode } }))
              }
            />
          ))}
        </div>
        {error && <p className="queue-error">{error}</p>}

        <ReporterCard />
        {signedIn && (
          <section className="play-extras">
            <AlertSettings />
          </section>
        )}
      </main>
    </>
  );
}
