import { describe, expect, it } from 'vitest';
import { ordinal, placeLabel, placeLabels, tournamentPlacements } from './results';

describe('tournamentPlacements', () => {
  it('puts the last stage first and earlier exits after, keeping ties', () => {
    const groups = {
      seeds: ['a', 'b', 'c', 'd', 'e', 'f'],
      placements: [
        { player: 'a', place: 1 },
        { player: 'b', place: 1 },
        { player: 'c', place: 3 },
        { player: 'd', place: 3 },
        { player: 'e', place: 5 },
        { player: 'f', place: 5 },
      ],
    };
    const final = {
      seeds: ['a', 'b', 'c', 'd'],
      placements: [
        { player: 'b', place: 1 },
        { player: 'a', place: 2 },
        { player: 'c', place: 3 },
        { player: 'd', place: 3 },
      ],
    };
    expect(tournamentPlacements([groups, final])).toEqual([
      { player: 'b', place: 1 },
      { player: 'a', place: 2 },
      { player: 'c', place: 3 },
      { player: 'd', place: 3 },
      { player: 'e', place: 5 },
      { player: 'f', place: 5 },
    ]);
  });
});

describe('place words', () => {
  it('writes ordinals and shared places', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 103].map(ordinal)).toEqual([
      '1st',
      '2nd',
      '3rd',
      '4th',
      '11th',
      '12th',
      '13th',
      '21st',
      '22nd',
      '103rd',
    ]);
    expect(placeLabel(5, 4)).toBe('5th–8th');
    expect(placeLabel(2, 1)).toBe('2nd');
    expect(
      placeLabels([
        { player: 'x', place: 3 },
        { player: 'y', place: 3 },
      ]).get('y'),
    ).toBe('3rd–4th');
  });
});
