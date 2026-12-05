import { describe, expect, it } from 'vitest';
import {
  canDelete,
  canMoveTo,
  closeCheckin,
  defaultSeeding,
  isBestOf,
  promotions,
  scoreSeries,
  signupStatus,
  signupsOpen,
  slugify,
  type Entry,
} from './lifecycle';

const entry = (player: string, status: Entry['status'], signedUpAt: number, checkedIn = false): Entry => ({
  player,
  status,
  signedUpAt,
  checkedIn,
});

describe('lifecycle', () => {
  it('moves forward through the agreed states', () => {
    expect(canMoveTo('draft', 'signups')).toBe(true);
    expect(canMoveTo('signups', 'checkin')).toBe(true);
    expect(canMoveTo('signups', 'seeding')).toBe(true); // check-in is optional
    expect(canMoveTo('checkin', 'seeding')).toBe(true);
    expect(canMoveTo('seeding', 'active')).toBe(true);
    expect(canMoveTo('active', 'finished')).toBe(true);
  });

  it('can reopen signups from seeding, but never leave finished or cancelled', () => {
    expect(canMoveTo('seeding', 'signups')).toBe(true);
    expect(canMoveTo('finished', 'active')).toBe(false);
    expect(canMoveTo('cancelled', 'draft')).toBe(false);
    expect(canMoveTo('draft', 'active')).toBe(false);
    expect(canMoveTo('active', 'seeding')).toBe(false);
  });

  it('only deletes drafts', () => {
    expect(canDelete('draft')).toBe(true);
    expect(canDelete('signups')).toBe(false);
  });
});

describe('signups and the waitlist', () => {
  it('registers until the cap, then waitlists', () => {
    const two = [entry('a', 'registered', 1), entry('b', 'registered', 2)];
    expect(signupStatus(two, 3)).toBe('registered');
    expect(signupStatus(two, 2)).toBe('waitlisted');
    expect(signupStatus(two, null)).toBe('registered');
  });

  it('does not count withdrawn or dropped players against the cap', () => {
    expect(signupStatus([entry('a', 'withdrawn', 1), entry('b', 'registered', 2)], 2)).toBe('registered');
  });

  it('promotes the earliest waitlisted players into free places', () => {
    const entries = [
      entry('a', 'registered', 1),
      entry('w2', 'waitlisted', 5),
      entry('w1', 'waitlisted', 4),
      entry('w3', 'waitlisted', 6),
    ];
    expect(promotions(entries, 3)).toEqual(['w1', 'w2']);
    expect(promotions(entries, 1)).toEqual([]);
  });
});

describe('closeCheckin', () => {
  it('drops no-shows and fills from checked-in waitlisted players in signup order', () => {
    const entries = [
      entry('a', 'registered', 1, true),
      entry('b', 'registered', 2, false),
      entry('c', 'registered', 3, false),
      entry('w1', 'waitlisted', 4, false),
      entry('w2', 'waitlisted', 5, true),
      entry('w3', 'waitlisted', 6, true),
    ];
    expect(closeCheckin(entries, 3)).toEqual({ dropped: ['b', 'c'], promoted: ['w2', 'w3'] });
  });

  it('promotes only as many as there is room for', () => {
    const entries = [
      entry('a', 'registered', 1, true),
      entry('b', 'registered', 2, false),
      entry('w1', 'waitlisted', 3, true),
      entry('w2', 'waitlisted', 4, true),
    ];
    expect(closeCheckin(entries, 2)).toEqual({ dropped: ['b'], promoted: ['w1'] });
  });
});

describe('defaultSeeding', () => {
  it('orders by rating, unrated last, ties by signup time', () => {
    expect(
      defaultSeeding([
        { player: 'new1', rating: null, signedUpAt: 1 },
        { player: 'mid', rating: 1100, signedUpAt: 5 },
        { player: 'top', rating: 1400, signedUpAt: 9 },
        { player: 'mid-early', rating: 1100, signedUpAt: 2 },
        { player: 'new0', rating: null, signedUpAt: 0 },
      ]),
    ).toEqual(['top', 'mid-early', 'mid', 'new0', 'new1']);
  });
});

describe('slugify', () => {
  it('makes share-link slugs', () => {
    expect(slugify('Winter Cup #3: Shattered Sun!')).toBe('winter-cup-3-shattered-sun');
    expect(slugify('Ünïcödé Cüp')).toBe('unicode-cup');
    expect(slugify('!!!')).toBe('tournament');
  });
});

describe('scoreSeries', () => {
  it('scores a valid best of 3', () => {
    expect(scoreSeries(3, 'a', 'b', ['a', 'b', 'a'])).toEqual({ winner: 'a', aGames: 2, bGames: 1 });
    expect(scoreSeries(3, 'a', 'b', ['b', 'b'])).toEqual({ winner: 'b', aGames: 0, bGames: 2 });
    expect(scoreSeries(1, 'a', 'b', ['b'])).toEqual({ winner: 'b', aGames: 0, bGames: 1 });
  });

  it('rejects unfinished series, extra games and strangers', () => {
    expect(scoreSeries(3, 'a', 'b', ['a'])).toHaveProperty('error');
    expect(scoreSeries(3, 'a', 'b', ['a', 'a', 'b'])).toHaveProperty('error');
    expect(scoreSeries(3, 'a', 'b', ['a', 'c', 'a'])).toHaveProperty('error');
  });

  it('only allows odd best-ofs up to 9', () => {
    expect([1, 3, 5, 7, 9].every(isBestOf)).toBe(true);
    expect([0, 2, 11, 3.5, '3'].some(isBestOf)).toBe(false);
  });
});

describe('signupsOpen', () => {
  const now = Date.parse('2026-12-05T12:00:00Z');
  it('follows the status when there is no cutoff', () => {
    expect(signupsOpen('signups', null, now)).toBe(true);
    expect(signupsOpen('checkin', null, now)).toBe(true);
    expect(signupsOpen('seeding', null, now)).toBe(false);
  });
  it('closes at the cutoff', () => {
    expect(signupsOpen('signups', '2026-12-05T12:00:01Z', now)).toBe(true);
    expect(signupsOpen('signups', '2026-12-05T12:00:00Z', now)).toBe(false);
    expect(signupsOpen('checkin', new Date('2026-12-05T11:00:00Z'), now)).toBe(false);
  });
});
