// Long-polling for the game's ranked polls (docs/ranked-v2-game-spec.md,
// "Polling"). Each answer carries a `stateKey`; a poll that sends it back as
// `since` is held open until the state differs from it, or until the hold
// runs out, so one request covers what used to be a dozen 2-second polls.
// The state is re-read every second while held, which also keeps the queue
// heartbeat fresh. Server only.

import { createHash } from 'node:crypto';

// How often a held poll looks again.
export const LONG_POLL_STEP_MS = 1000;

export const stateKey = (view: unknown): string =>
  createHash('sha1').update(JSON.stringify(view)).digest('hex').slice(0, 16);

export const isStateKey = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{16}$/.test(v);

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });

// Read the state, then, while it still matches `since`, keep re-reading it
// until it changes, the hold runs out or the caller goes away. `read` is
// called at least once; the answer is the last thing it returned. A read that
// produces something other than a state (an error answer) ends the hold.
export async function holdWhileUnchanged<T>(opts: {
  since: string | null;
  holdMs: number;
  read: () => Promise<T>;
  key: (value: T) => string | null;
  signal?: AbortSignal;
  stepMs?: number;
  now?: () => number;
}): Promise<T> {
  const now = opts.now ?? Date.now;
  const step = opts.stepMs ?? LONG_POLL_STEP_MS;
  const until = now() + opts.holdMs;
  let value = await opts.read();
  while (opts.since !== null && opts.key(value) === opts.since) {
    const left = until - now();
    if (left <= 0 || opts.signal?.aborted) break;
    await sleep(Math.min(step, left), opts.signal);
    if (opts.signal?.aborted) break;
    value = await opts.read();
  }
  return value;
}
