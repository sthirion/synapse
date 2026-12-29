import type { HostStateView } from '@synapse/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// Loaded up front, so that a slow first import of the lazy routes stays out of the time limits.
import './DisplayPage';
import './ScreenPage';
import { ACK_TIMEOUT_MS } from '../hooks/useLiveSession';
import { DISPLAY_TOKEN, EXCHANGE, displaySlide } from '../test/bigScreenFixtures';
import { fakeIo, latestSocket, sockets } from '../test/fakeSocket';
import { installFetch, jsonResponse } from '../test/fetchMock';
import { hostLobby, hostRoutes, hostSlide, openHost, stubWidth } from '../test/hostFixtures';
import { SESSION_ID, SLIDE_ONE, SLIDE_TWO, lobbyState, slideState } from '../test/liveFixtures';
import { renderApp } from '../test/renderApp';
import { ACME_ID } from '../test/workspaceFixtures';

vi.mock('socket.io-client', () => ({
  io: (url: string, options: unknown) => fakeIo(url, options),
}));

beforeEach(() => {
  sockets.length = 0;
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const WAITING = 'Waiting for the standings...';

type View = 'hidden' | 'leaderboard' | 'podium';
type Entry = [rank: number, nickname: string, total: number];

const entries = (view: View, ...people: Entry[]) => ({
  view,
  entries: people.map(([rank, nickname, total]) => ({ rank, nickname, total })),
});

/** Connects again at once, without waiting for the retry delay. */
function reconnect(state: unknown) {
  latestSocket().drop();
  act(() => void window.dispatchEvent(new Event('online')));
  latestSocket().accept(state);
}

describe('standings on the big screen', () => {
  const shown = (view: View, seq = 2, extra: Record<string, unknown> = {}) =>
    displaySlide({ seq, phase: 'results', extra: { standings: view, ...extra } });

  async function bigScreen(view: View = 'leaderboard', extra: Record<string, unknown> = {}) {
    installFetch({ [EXCHANGE]: () => jsonResponse(200, { sessionId: SESSION_ID }) });
    const rendered = renderApp(`/display/${DISPLAY_TOKEN}`);
    await waitFor(() => expect(sockets.length).toBeGreaterThan(0));
    latestSocket().accept(shown(view, 2, extra));
    return rendered;
  }

  const send = (payload: unknown) => latestSocket().send('standings', payload);
  const state = (next: unknown) => latestSocket().send('state', next);
  const items = () => screen.queryAllByRole('listitem').map((item) => item.textContent);
  const heading = () => screen.getByRole('heading', { level: 2 }).textContent;

  it('shows the heading and the entries in the received order, in place of the slide', async () => {
    await bigScreen();

    send(
      entries('leaderboard', [2, 'Grace', 900], [1, 'Ada', 1500], [2, 'Linus', 1], [4, 'Bo', 0]),
    );

    expect(heading()).toBe('Leaderboard');
    expect(items()).toEqual([
      '2 Grace 900 points',
      '1 Ada 1,500 points',
      '2 Linus 1 point',
      '4 Bo 0 points',
    ]);
    expect(screen.queryByText('Hello')).not.toBeInTheDocument();
    expect(screen.getByText('Join code')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /leaderboard|podium/ })).not.toBeInTheDocument();
  });

  it('shows the entries in the host big screen window as well', async () => {
    hostRoutes();
    renderApp(`/w/${ACME_ID}/s/${SESSION_ID}/screen`);
    await waitFor(() => expect(sockets.length).toBeGreaterThan(0));
    const config = { title: 'Agenda', body: '' };
    latestSocket().accept(
      hostSlide({ config, phase: 'results', extra: { standings: 'leaderboard' } }),
    );

    send(entries('leaderboard', [1, 'Ada', 1500]));

    expect(heading()).toBe('Leaderboard');
    expect(items()).toEqual(['1 Ada 1,500 points']);
  });

  it('leaves the join area out when the banner is off', async () => {
    await bigScreen('leaderboard', { bannerVisible: false });

    send(entries('leaderboard', [1, 'Ada', 5]));

    expect(screen.queryByText('Join code')).not.toBeInTheDocument();
  });

  it('keeps the slide view while the standings are hidden, also after an event', async () => {
    await bigScreen('hidden');

    send(entries('leaderboard', [1, 'Ada', 1500]));

    expect(screen.getByText('Hello')).toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain('Ada');
  });

  it('sizes podium places by rank and keeps the received reading order', async () => {
    await bigScreen('podium');

    send(entries('podium', [1, 'Ada', 9], [1, 'Grace', 9], [2, 'Linus', 5], [4, 'Bo', 1]));

    expect(heading()).toBe('Podium');
    const classes = screen.getAllByRole('listitem').map((item) => item.className.split('--')[1]);
    expect(classes).toEqual(['first', 'first', 'second', undefined]);
    expect(items().map((text) => text?.split(' ')[1])).toEqual(['Ada', 'Grace', 'Linus', 'Bo']);
  });

  it('shows a nickname with markup as text, isolated for direction', async () => {
    await bigScreen();

    send(entries('leaderboard', [1, '<b>Ada</b>', 1]));

    expect(screen.getByText('<b>Ada</b>').tagName).toBe('BDI');
    expect(screen.getByRole('list').querySelector('b')).toBeNull();
  });

  it('waits without a time limit until entries of the shown view arrive', async () => {
    await bigScreen('podium');

    send(entries('leaderboard', [1, 'Ada', 1]));
    send({ total: 1, rank: 1, players: 1 });
    send({ view: 'podium', entries: [{ rank: 1, nickname: 'Ada', total: 1, extra: true }] });

    expect(heading()).toBe('Podium');
    expect(screen.getByText(WAITING)).toBeInTheDocument();
    expect(items()).toEqual([]);
  });

  it('says that there is nobody to show for an empty list', async () => {
    await bigScreen();

    send(entries('leaderboard'));

    expect(screen.getByText('No participants to show.')).toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('replaces the list, and keeps it after an unreadable event', async () => {
    await bigScreen();
    send(entries('leaderboard', [1, 'Ada', 2], [2, 'Grace', 1]));

    send(entries('leaderboard', [1, 'Ada', 2]));
    send({ view: 'leaderboard' });

    expect(items()).toEqual(['1 Ada 2 points']);
  });

  it('holds no entry while blank and shows the latest ones afterwards', async () => {
    await bigScreen();
    send(entries('leaderboard', [1, 'Ada', 2]));

    state(shown('leaderboard', 3, { blank: true }));
    expect(document.body.innerHTML).not.toContain('Ada');
    send(entries('leaderboard', [1, 'Grace', 3]));
    state(shown('leaderboard', 4));

    expect(items()).toEqual(['1 Grace 3 points']);
  });

  it.each([
    ['another slide', () => displaySlide({ seq: 3, slideId: SLIDE_TWO, phase: 'results' })],
    ['hidden standings', () => shown('hidden', 3)],
    ['the other view', () => shown('podium', 3)],
  ])('drops the entries for good on %s', async (_name, next) => {
    await bigScreen();
    send(entries('leaderboard', [1, 'Ada', 2]));

    state(next());
    expect(document.body.innerHTML).not.toContain('Ada');
    state(shown('leaderboard', 4));

    expect(screen.getByText(WAITING)).toBeInTheDocument();
  });

  it('keeps the entries over a lost connection until the next event', async () => {
    await bigScreen();
    send(entries('leaderboard', [1, 'Ada', 2]));

    latestSocket().drop();
    expect(screen.getByText('Reconnecting...')).toBeInTheDocument();
    expect(items()).toEqual(['1 Ada 2 points']);
    act(() => void window.dispatchEvent(new Event('online')));
    latestSocket().accept(shown('leaderboard', 3));
    expect(items()).toEqual(['1 Ada 2 points']);
    send(entries('leaderboard', [1, 'Grace', 3]));

    expect(items()).toEqual(['1 Grace 3 points']);
  });

  it('puts no standings text in a live region', async () => {
    const { container } = await bigScreen();

    send(entries('leaderboard', [1, 'Ada', 2]));

    const live = container.querySelectorAll('[role="status"], [role="alert"], [aria-live]');
    expect([...live].map((region) => region.textContent).join('')).toBe('');
  });

  it('has no accessibility violations', async () => {
    const { container } = await bigScreen('podium');

    send(entries('podium', [1, 'Ada', 2]));

    const results = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
    expect(results.violations).toEqual([]);
  });
});

const NAMES = ['Show leaderboard', 'Show podium', 'Hide leaderboard', 'Hide podium'];
const BOTH = ['leaderboard', 'podium'];

const LEADERBOARD = { cmd: 'showStandings', view: 'leaderboard' };
const PODIUM = { cmd: 'showStandings', view: 'podium' };

describe.each(['remote', 'present'] as const)('standings controls: %s', (page) => {
  const host = (standings: View, allowed: string[], seq = 2) =>
    hostSlide({ seq, phase: 'results', extra: { standings, allowedStandings: allowed } });
  const open = (state = host('hidden', BOTH)) => {
    stubWidth(true);
    return openHost({ page, state });
  };
  const offered = () =>
    screen
      .queryAllByRole('button')
      .map((button) => button.textContent)
      .filter((name) => NAMES.includes(name));
  const button = (name: string) => screen.getByRole('button', { name });
  const sent = () => latestSocket().emitted.map((item) => item.message);
  const state = (next: unknown) => latestSocket().send('state', next);

  it.each<[string[], View, string[]]>([
    [[], 'hidden', []],
    [['leaderboard'], 'hidden', ['Show leaderboard']],
    [['leaderboard'], 'leaderboard', ['Hide leaderboard']],
    [BOTH, 'hidden', ['Show leaderboard', 'Show podium']],
    [BOTH, 'leaderboard', ['Show podium', 'Hide leaderboard']],
    [BOTH, 'podium', ['Show leaderboard', 'Hide podium']],
    [[], 'leaderboard', ['Hide leaderboard']],
    [[], 'podium', ['Hide podium']],
  ])('with %j allowed and %s shown offers %j', async (allowed, shown, names) => {
    await open(host(shown, allowed));

    expect(offered()).toEqual(names);
  });

  it('offers none in the lobby', async () => {
    await open(hostLobby());

    expect(offered()).toEqual([]);
  });

  it.each<[string, View, View]>([
    ['Show leaderboard', 'hidden', 'leaderboard'],
    ['Show podium', 'hidden', 'podium'],
    ['Hide leaderboard', 'leaderboard', 'hidden'],
    ['Hide podium', 'podium', 'hidden'],
  ])('"%s" sends its command once and waits for the state', async (name, shown, view) => {
    const { user } = await open(host(shown, BOTH));

    await user.click(button(name));
    await latestSocket().emitted[0]!.reply({ ok: true });

    expect(sent()).toEqual([{ cmd: 'showStandings', view }]);
    expect(button(name)).toBeInTheDocument();
  });

  it('says what the big screen shows', async () => {
    await open();

    state(host('podium', BOTH, 3));
    expect(screen.getByText('Showing the podium')).toBeInTheDocument();
    state(host('leaderboard', BOTH, 4));
    expect(screen.getByText('Showing the leaderboard')).toBeInTheDocument();
  });

  // After a revealed quiz question the leaderboard comes first, after the last one the podium too.
  it.each<[string, HostStateView, object]>([
    ['shows the leaderboard first', host('hidden', ['leaderboard']), LEADERBOARD],
    ['then moves on', host('leaderboard', ['leaderboard']), { cmd: 'next' }],
    ['shows the leaderboard before the podium', host('hidden', BOTH), LEADERBOARD],
    ['shows the podium after it', host('leaderboard', BOTH), PODIUM],
    ['moves on from the podium', host('podium', BOTH), { cmd: 'next' }],
    ['moves on when nothing is scored', host('hidden', []), { cmd: 'next' }],
  ])('"Next" %s', async (_name, before, command) => {
    await open(before);

    fireEvent.click(button('Next'));

    expect(sent()).toContainEqual(command);
    expect(sent()).toHaveLength(1);
  });

  it('keeps "Next" usable on the last slide until the podium has been shown', async () => {
    const last = (standings: View, seq: number) =>
      hostSlide({
        seq,
        index: 7,
        phase: 'results',
        extra: { standings, allowedStandings: BOTH },
      });
    await open(last('hidden', 2));
    expect(button('Next')).not.toHaveAttribute('aria-disabled');

    state(last('leaderboard', 3));
    expect(button('Next')).not.toHaveAttribute('aria-disabled');

    state(last('podium', 4));
    expect(button('Next')).toHaveAttribute('aria-disabled', 'true');
  });

  it.each<[string, View, View, string[], string]>([
    ['Show leaderboard', 'hidden', 'leaderboard', BOTH, 'Hide leaderboard'],
    ['Show podium', 'hidden', 'podium', BOTH, 'Hide podium'],
    ['Hide podium', 'podium', 'leaderboard', BOTH, 'Hide leaderboard'],
    ['Hide leaderboard', 'leaderboard', 'podium', BOTH, 'Hide podium'],
    ['Hide leaderboard', 'leaderboard', 'hidden', BOTH, 'Show leaderboard'],
    ['Hide leaderboard', 'leaderboard', 'hidden', [], 'Next'],
    ['Show podium', 'hidden', 'hidden', [], 'Next'],
    ['Show podium', 'hidden', 'leaderboard', BOTH, 'Show podium'],
  ])('moves focus from "%s" (%s to %s, %j) to "%s"', async (from, before, after, allowed, to) => {
    await open(host(before, BOTH));
    act(() => button(from).focus());

    state(host(after, allowed, 3));

    expect(button(to)).toHaveFocus();
  });

  it('leaves the focus elsewhere when the buttons change', async () => {
    await open();
    act(() => button('Previous').focus());

    state(host('hidden', [], 3));

    expect(button('Previous')).toHaveFocus();
  });

  it('keeps buttons and focus when the command is refused', async () => {
    const { user } = await open();

    await user.click(button('Show leaderboard'));
    await latestSocket().emitted[0]!.reply({ ok: false, error: 'invalid_command' });

    expect(screen.getByRole('alert')).toHaveTextContent('That is not possible now.');
    expect(button('Show leaderboard')).toHaveFocus();
    expect(sent()).toHaveLength(1);
  });

  it('sends nothing again after a timeout and follows a later state', async () => {
    await open();
    vi.useFakeTimers();
    act(() => button('Show leaderboard').focus());

    fireEvent.click(button('Show leaderboard'));
    await act(() => vi.advanceTimersByTimeAsync(ACK_TIMEOUT_MS));
    vi.useRealTimers();

    expect(screen.getByRole('alert')).toHaveTextContent('No confirmation received.');
    expect(button('Show leaderboard')).toHaveFocus();
    expect(sent()).toHaveLength(1);
    state(host('leaderboard', BOTH, 3));
    expect(button('Hide leaderboard')).toHaveFocus();
  });
});

describe('remote order', () => {
  it('puts the standings buttons after the move buttons', async () => {
    await openHost({
      page: 'remote',
      state: hostSlide({ phase: 'results', extra: { allowedStandings: BOTH } }),
    });

    const names = screen.getAllByRole('button').map((button) => button.textContent);
    const first = names.indexOf('Next');
    expect(names.slice(first, first + 4)).toEqual([
      'Next',
      'Previous',
      'Show leaderboard',
      'Show podium',
    ]);
  });
});

describe('total and rank on the phone', () => {
  const config = { title: 'Question', multiple: false, options: [{ id: 'a', text: 'Yes' }] };
  const quiz = (
    seq: number,
    phase: 'open' | 'closed' | 'results' = 'results',
    slideId = SLIDE_ONE,
    response: { optionIds: string[] } | null = null,
  ) => slideState({ seq, slideId, type: 'quiz', config, phase, response });
  const standing = (total = 1200, rank = 2, players = 4) =>
    latestSocket().send('standings', { total, rank, players });
  const region = () => screen.getByTestId('standing-announcer');

  function phone(first: unknown = quiz(2)) {
    const rendered = renderApp(`/live/${SESSION_ID}`);
    latestSocket().accept(first);
    return rendered;
  }

  /** Every text the live region receives from now on. */
  function announcements() {
    const heard: string[] = [];
    const observer = new MutationObserver(() => {
      if (region().textContent) heard.push(region().textContent);
    });
    observer.observe(region(), { childList: true, subtree: true, characterData: true });
    return async () => {
      await act(() => Promise.resolve());
      return heard;
    };
  }

  const text = 'Total: 1,200 points. Rank 2 of 4';

  it('shows total and rank beside the result and announces them once, keeping focus', async () => {
    phone();
    const option = screen.getByRole('button', { name: /Yes/ });
    act(() => option.focus());
    const heard = announcements();

    standing();

    expect(screen.getByText('Total: 1,200 points')).toBeInTheDocument();
    expect(screen.getByText('Rank 2 of 4')).toBeInTheDocument();
    expect(await heard()).toEqual([text]);
    expect(document.querySelector('.quiz-result')).toHaveTextContent('You did not answer');
    expect(document.querySelector('.quiz-result')).not.toHaveTextContent('Rank');
    expect(option).toHaveFocus();
  });

  const answered = () => quiz(2, 'results', SLIDE_ONE, { optionIds: ['a'] });

  it('keeps the verdict and points of my answer beside the standing', () => {
    phone(answered());
    latestSocket().send('feedback', {
      slideId: SLIDE_ONE,
      feedback: { correct: true, points: 500 },
    });

    standing();

    const result = document.querySelector('.quiz-result');
    expect(result).toHaveTextContent('Correct');
    expect(result).toHaveTextContent('500 points');
    expect(screen.getByText('Rank 2 of 4')).toBeInTheDocument();
  });

  it('shows the standing of an answer whose feedback has not arrived', () => {
    phone(answered());

    standing();

    expect(screen.getByText('Rank 2 of 4')).toBeInTheDocument();
    expect(document.querySelector('.quiz-result')).toBeEmptyDOMElement();
  });

  it('announces the same standing on the next revealed slide, also in one render', async () => {
    phone();
    standing();
    const heard = announcements();

    act(() => {
      latestSocket().send('state', quiz(3, 'results', SLIDE_TWO));
      standing();
    });

    expect(await heard()).toEqual([text]);
  });

  it.each([
    [1200, 1, 'Total: 1,200 points. Rank 1 of 4'],
    [1, 2, 'Total: 1 point. Rank 2 of 4'],
  ])('announces total %i and rank %i when they change', async (total, rank, expected) => {
    phone();
    standing();
    const heard = announcements();

    standing(total, rank);

    expect(await heard()).toEqual([expected]);
  });

  it('updates the number of players without an announcement', async () => {
    phone();
    standing();
    const heard = announcements();

    standing(1200, 2, 3);

    expect(screen.getByText('Rank 2 of 3')).toBeInTheDocument();
    expect(await heard()).toEqual([]);
  });

  it('keeps the standing over a reconnect without announcing it again', async () => {
    phone();
    standing();
    const heard = announcements();

    reconnect(quiz(3));
    standing();

    expect(screen.getByText('Rank 2 of 4')).toBeInTheDocument();
    expect(await heard()).toEqual([]);
  });

  it('looks the same while the host shows standings or blanks the screen', () => {
    phone();
    standing();

    latestSocket().send('state', { ...quiz(3), standings: 'podium', blank: true });

    expect(screen.getByText('Rank 2 of 4')).toBeInTheDocument();
  });

  it.each([
    ['another slide at the results', () => quiz(3, 'results', SLIDE_TWO)],
    ['another open slide', () => quiz(3, 'open', SLIDE_TWO)],
    ['the same slide when closed', () => quiz(3, 'closed')],
    ['the lobby', () => lobbyState(3)],
  ])('drops the standing on %s', (_name, next) => {
    phone();
    standing();

    latestSocket().send('state', next());

    expect(screen.queryByText(/Rank \d/)).not.toBeInTheDocument();
  });

  it('announces the same standing again after a return to the slide', async () => {
    phone();
    standing();
    latestSocket().send('state', quiz(3, 'open', SLIDE_TWO));
    expect(region()).toHaveTextContent('');
    latestSocket().send('state', quiz(4));
    const heard = announcements();

    standing();

    expect(await heard()).toEqual([text]);
  });

  it.each(['open', 'closed'] as const)('ignores a standing on a %s slide', (phase) => {
    phone(quiz(2, phase));

    standing();
    latestSocket().send('state', quiz(3));

    expect(screen.queryByText(/Rank \d/)).not.toBeInTheDocument();
  });

  it.each([
    ['a rank of 0', { total: 1, rank: 0, players: 1 }],
    ['the big screen shape', entries('leaderboard', [1, 'Ada', 1])],
  ])('shows nothing for %s, and keeps a readable standing after it', (_name, payload) => {
    phone();

    latestSocket().send('standings', payload);
    expect(screen.queryByText(/Total:|Rank/)).not.toBeInTheDocument();
    standing();
    latestSocket().send('standings', payload);

    expect(screen.getByText('Rank 2 of 4')).toBeInTheDocument();
  });

  it('ignores a standing after a state that could not be read', () => {
    phone();

    latestSocket().send('state', { seq: 3 });
    standing();
    latestSocket().send('state', quiz(4));

    expect(screen.queryByText(/Rank \d/)).not.toBeInTheDocument();
  });

  it('has no standings button and no accessibility violations', async () => {
    const { container } = phone({ ...quiz(2), standings: 'leaderboard' });

    standing();

    expect(screen.queryByRole('button', { name: /leaderboard|podium/ })).not.toBeInTheDocument();
    expect(within(container).getByText('Rank 2 of 4')).toBeInTheDocument();
    const results = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
    expect(results.violations).toEqual([]);
  });
});

describe('standings in the presenter view', () => {
  const shown = (standings: View, allowed: string[], seq = 2) =>
    hostSlide({ seq, phase: 'results', extra: { standings, allowedStandings: allowed } });
  const upNext = () =>
    screen.getByRole('heading', { name: 'Next' }).nextElementSibling?.textContent;

  it('replaces the slide by the leaderboard while it is on the big screen', async () => {
    stubWidth(true);
    await openHost({ page: 'present', state: shown('leaderboard', ['leaderboard']) });
    latestSocket().send('standings', entries('leaderboard', [1, 'Zed', 1500]));

    const stage = screen.getByRole('group', { name: 'Current slide' });
    expect(within(stage).getByRole('heading', { name: 'Leaderboard' })).toBeInTheDocument();
    expect(within(stage).getByText('Zed')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Agenda' })).not.toBeInTheDocument();

    latestSocket().send('state', shown('hidden', ['leaderboard'], 3));
    expect(screen.getByRole('heading', { name: 'Agenda' })).toBeInTheDocument();
  });

  it('names what comes next: leaderboard, podium, then the slide', async () => {
    stubWidth(true);
    await openHost({ page: 'present', state: shown('hidden', BOTH) });
    expect(upNext()).toBe('Leaderboard');

    latestSocket().send('state', shown('leaderboard', BOTH, 3));
    expect(upNext()).toBe('Podium');

    latestSocket().send('state', shown('podium', BOTH, 4));
    expect(upNext()).toBe('Wrap-up');
  });
});
