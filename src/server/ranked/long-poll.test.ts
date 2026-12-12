import { describe, expect, it } from 'vitest';
import { holdWhileUnchanged, isStateKey, stateKey } from './long-poll';

// A read that returns the values in turn, then keeps returning the last one.
function reads<T>(...values: T[]) {
  let i = 0;
  const read = async () => values[Math.min(i++, values.length - 1)];
  return { read, count: () => i };
}

describe('stateKey', () => {
  it('is 16 hex chars and follows the content', () => {
    expect(isStateKey(stateKey({ a: 1 }))).toBe(true);
    expect(stateKey({ a: 1 })).toBe(stateKey({ a: 1 }));
    expect(stateKey({ a: 1 })).not.toBe(stateKey({ a: 2 }));
    expect(isStateKey('nope')).toBe(false);
  });
});

describe('holdWhileUnchanged', () => {
  const key = (v: string) => stateKey(v);

  it('answers at once without `since`', async () => {
    const r = reads('a', 'b');
    expect(await holdWhileUnchanged({ since: null, holdMs: 5000, read: r.read, key, stepMs: 1 })).toBe('a');
    expect(r.count()).toBe(1);
  });

  it('answers at once when the state already differs from `since`', async () => {
    const r = reads('b');
    const out = await holdWhileUnchanged({ since: key('a'), holdMs: 5000, read: r.read, key, stepMs: 1 });
    expect(out).toBe('b');
    expect(r.count()).toBe(1);
  });

  it('holds until the state changes', async () => {
    const r = reads('a', 'a', 'a', 'b');
    const out = await holdWhileUnchanged({ since: key('a'), holdMs: 5000, read: r.read, key, stepMs: 1 });
    expect(out).toBe('b');
    expect(r.count()).toBe(4);
  });

  it('gives up when the hold runs out', async () => {
    let t = 0;
    const r = reads('a');
    const out = await holdWhileUnchanged({
      since: key('a'),
      holdMs: 3000,
      read: async () => {
        t += 1000;
        return r.read();
      },
      key,
      stepMs: 1,
      now: () => t,
    });
    expect(out).toBe('a');
    expect(r.count()).toBe(3);
  });

  it('stops when the caller goes away', async () => {
    const ac = new AbortController();
    const r = reads('a');
    setTimeout(() => ac.abort(), 20);
    const started = Date.now();
    const out = await holdWhileUnchanged({
      since: key('a'),
      holdMs: 10_000,
      read: r.read,
      key,
      stepMs: 5000,
      signal: ac.signal,
    });
    expect(out).toBe('a');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('never holds an error answer', async () => {
    const r = reads<string | null>(null);
    const out = await holdWhileUnchanged<string | null>({
      since: key('a'),
      holdMs: 5000,
      read: r.read,
      key: (v) => (v === null ? null : key(v)),
      stepMs: 1,
    });
    expect(out).toBeNull();
    expect(r.count()).toBe(1);
  });
});
