import type { SessionContentSnapshot, SessionState } from '@synapse/shared';
import { describe, expect, it } from 'vitest';
import { scoredRegistry } from '../../test/fixtures/slide-types.js';
import type { PlayerTotalRow } from './response-repository.js';
import {
  allowedStandings,
  isScoredSlide,
  participantStandings,
  rankPlayers,
  revealedScoredSlideIds,
  staffStandings,
} from './standings.js';
import type { LiveState } from './state-machine.js';

const slide = (id: string, type: string): SessionContentSnapshot['slides'][number] => ({
  id,
  type,
  configVersion: 1,
  config: {},
  notes: '',
  image: null,
});

const player = (nickname: string, total: number, timeMs = 0): PlayerTotalRow => ({
  participantId: `id-${nickname}`,
  nickname,
  nicknameKey: nickname,
  total,
  timeMs,
});

const state = (values: Partial<SessionState> = {}): SessionState => ({
  seq: 1,
  slideIndex: 0,
  phase: 'results',
  deadline: null,
  joinLocked: false,
  bannerVisible: true,
  blank: false,
  standings: 'hidden',
  slideStates: {},
  ...values,
});

describe('isScoredSlide', () => {
  it.each([
    ['scored', true],
    ['answering', false],
    ['content', false],
    ['zq-unknown', false],
  ])('%s gives %s', (type, expected) => {
    expect(isScoredSlide(slide('a', type), scoredRegistry)).toBe(expected);
  });
});

describe('allowedStandings', () => {
  const slidesScored = (...scored: boolean[]) => ({
    count: scored.length,
    isScored: (index: number) => scored[index] === true,
  });
  const live = (values: Partial<SessionState> = {}): LiveState => ({
    status: 'live',
    state: state(values),
  });

  it('gives both views on the last scored slide, also with unscored slides after it', () => {
    expect(allowedStandings(live(), slidesScored(true, false, false))).toEqual([
      'leaderboard',
      'podium',
    ]);
  });

  it('gives the leaderboard only while a scored slide follows', () => {
    expect(allowedStandings(live(), slidesScored(true, false, true))).toEqual(['leaderboard']);
  });

  it.each<[string, LiveState, boolean]>([
    ['the lobby', { status: 'lobby', state: state() }, true],
    ['an open slide', live({ phase: 'open' }), true],
    ['a closed slide', live({ phase: 'closed' }), true],
    ['an unscored slide', live(), false],
  ])('gives nothing in %s', (_name, current, scored) => {
    expect(allowedStandings(current, slidesScored(scored))).toEqual([]);
  });
});

describe('revealedScoredSlideIds', () => {
  it('takes the current slide and visited ones in results that score', () => {
    const content = {
      presentationTitle: 't',
      slides: [
        slide('current', 'scored'),
        slide('revealed', 'scored'),
        slide('closed', 'scored'),
        slide('unvisited', 'scored'),
        slide('unscored', 'answering'),
        slide('unknown', 'zq-unknown'),
      ],
    };
    const results = { phase: 'results' as const, deadline: null };

    const ids = revealedScoredSlideIds(
      content,
      state({
        slideStates: {
          revealed: results,
          closed: { phase: 'closed', deadline: null },
          unscored: results,
          unknown: results,
        },
      }),
      scoredRegistry,
    );

    expect(ids).toEqual(['current', 'revealed']);
  });

  it('leaves out a current slide that is not revealed', () => {
    const content = { presentationTitle: 't', slides: [slide('current', 'scored')] };

    expect(revealedScoredSlideIds(content, state({ phase: 'closed' }), scoredRegistry)).toEqual([]);
  });
});

describe('rankPlayers', () => {
  const order = (players: PlayerTotalRow[]) =>
    rankPlayers(players).map(({ nickname, rank }) => [nickname, rank]);

  it('orders by total, shares ranks and skips the next one (AC-4 example)', () => {
    expect(
      order([
        player('Ken', 0),
        player('Linus', 1200, 15_000),
        player('Ada', 1500, 10_000),
        player('Grace', 1200, 8000),
      ]),
    ).toEqual([
      ['Ada', 1],
      ['Grace', 2],
      ['Linus', 2],
      ['Ken', 4],
    ]);
  });

  it('orders equal totals and times by code units, not by locale or bytes', () => {
    // U+1F600 starts with the code unit D83D, which is below U+FF21; its UTF-8 bytes are above.
    const names = ['\uFF21', 'a', '\u{1F600}', 'Z'];

    const ordered = rankPlayers(names.map((name) => player(name, 100, 5)));

    expect(ordered.map(({ nickname }) => nickname)).toEqual(['Z', 'a', '\u{1F600}', '\uFF21']);
    expect(ordered.map(({ rank }) => rank)).toEqual([1, 1, 1, 1]);
  });

  it('orders ties by nickname key, not by nickname', () => {
    // By nickname `Zoe` is first; by key `adam` is.
    const ordered = rankPlayers([
      { ...player('Zoe', 100, 5), nicknameKey: 'zoe' },
      player('adam', 100, 5),
    ]);

    expect(ordered.map(({ nickname }) => nickname)).toEqual(['adam', 'Zoe']);
  });

  it('gives no players an empty list and does not reorder its input', () => {
    const input = [player('b', 0), player('a', 1)];

    expect(rankPlayers([])).toEqual([]);
    rankPlayers(input);
    expect(input.map(({ nickname }) => nickname)).toEqual(['b', 'a']);
  });
});

describe('events', () => {
  const ranked = rankPlayers(
    ['a', 'b', 'c', 'd', 'e', 'f'].map((name, index) =>
      // The fifth and the sixth tie.
      player(name, index < 4 ? 1000 - index : 1),
    ),
  );

  it.each([
    ['leaderboard', ['a', 'b', 'c', 'd', 'e']],
    ['podium', ['a', 'b', 'c']],
  ] as const)('cuts the %s at its size', (view, names) => {
    const event = staffStandings(view, ranked);

    expect(event.view).toBe(view);
    expect(event.entries.map(({ nickname }) => nickname)).toEqual(names);
    expect(event.entries[0]).toEqual({ rank: 1, nickname: 'a', total: 1000 });
  });

  it('gives each participant their own total, rank and the number of players only', () => {
    expect(participantStandings(ranked).get('id-f')).toEqual({ total: 1, rank: 5, players: 6 });
  });
});
