import { describe, expect, it } from 'vitest';
import { participantStandingsEvent, staffStandingsEvent } from './standings.js';

const entry = { rank: 1, nickname: 'Ada', total: 1500 };
const own = { total: 1200, rank: 2, players: 4 };

describe('staffStandingsEvent', () => {
  it.each([
    ['a leaderboard without players', { view: 'leaderboard', entries: [] }],
    ['a full leaderboard', { view: 'leaderboard', entries: Array(5).fill(entry) }],
    ['a podium', { view: 'podium', entries: [entry] }],
  ])('accepts %s', (_name, value) => {
    expect(staffStandingsEvent.parse(value)).toEqual(value);
  });

  it.each([
    ['the hidden view', { view: 'hidden', entries: [] }],
    ['six entries', { view: 'leaderboard', entries: Array(6).fill(entry) }],
    ['rank 0', { view: 'podium', entries: [{ ...entry, rank: 0 }] }],
    ['an id in an entry', { view: 'podium', entries: [{ ...entry, id: 'x' }] }],
    ['an extra key', { view: 'podium', entries: [], players: 1 }],
  ])('refuses %s', (_name, value) => {
    expect(staffStandingsEvent.safeParse(value).success).toBe(false);
  });
});

describe('participantStandingsEvent', () => {
  it('accepts a total, a rank and the number of players', () => {
    expect(participantStandingsEvent.parse(own)).toEqual(own);
  });

  it.each([
    ['a nickname', { ...own, nickname: 'Ada' }],
    ['a view', { ...own, view: 'leaderboard' }],
    ['no players', { total: 0, rank: 1 }],
    ['zero players', { ...own, players: 0 }],
  ])('refuses %s', (_name, value) => {
    expect(participantStandingsEvent.safeParse(value).success).toBe(false);
  });
});
