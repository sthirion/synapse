import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeIo, latestSocket, sockets } from '../test/fakeSocket';
import {
  SERVER_NOW,
  SESSION_ID,
  SLIDE_ONE,
  SLIDE_TWO,
  lobbyState,
  slideState,
} from '../test/liveFixtures';
import { fixtureRoutes } from '../test/liveViewsFixture';
import { renderApp } from '../test/renderApp';

vi.mock('socket.io-client', () => ({
  io: (url: string, options: unknown) => fakeIo(url, options),
}));

const PATH = `/live/${SESSION_ID}`;
const MARKER = `synapse.join.${SESSION_ID}`;
const OUT_OF_DATE = 'This page is out of date. Reload it to continue.';

beforeEach(() => {
  sockets.length = 0;
  window.localStorage.clear();
});

afterEach(() => void vi.restoreAllMocks());

const announced = () => screen.getByTestId('announcer').textContent;
const heading = () => screen.getByRole('heading', { level: 1 });
const view = () => screen.getByText(/^view:/).textContent;

async function violations() {
  const result = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } });
  return result.violations;
}

function join(state: unknown = lobbyState(), path = PATH) {
  const rendered = renderApp(path);
  latestSocket().accept(state);
  return rendered;
}

describe('LivePage lobby and slides', () => {
  it('shows "Connecting" first, and the banner only after a failed attempt', () => {
    renderApp(PATH);

    expect(screen.getByText('Connecting to the session...')).toBeInTheDocument();
    expect(screen.queryByText('Reconnecting...')).not.toBeInTheDocument();
    expect(heading()).toHaveTextContent('Live session');

    latestSocket().refuse('unavailable');

    expect(screen.getByText('Connecting to the session...')).toBeInTheDocument();
    expect(document.querySelector('.live-banner')).toHaveTextContent('Reconnecting...');
  });

  it('shows the lobby with the title as h1 and the nickname', () => {
    join();

    expect(heading()).toHaveTextContent('Team kick-off');
    expect(screen.getByText("You're in")).toBeInTheDocument();
    expect(screen.getByText('Your nickname:').parentElement).toHaveTextContent(
      'Your nickname: Ada',
    );
    expect(screen.getByText('Waiting for the host to start.')).toBeInTheDocument();
    expect(document.title).toBe('Team kick-off - Synapse');
  });

  it.each([
    ['lobby', lobbyState()],
    ['slide', slideState()],
  ])('shows markup in the presentation title as text (%s)', (_name, state) => {
    const { container } = join({ ...state, title: '<b>Kick</b>' });

    expect(heading().textContent).toBe('<b>Kick</b>');
    expect(container.querySelector('b')).toBeNull();
  });

  it('shows markup in a nickname as text', () => {
    const { container } = join(lobbyState(1, '<b>Ada</b>'));

    expect(screen.getByText('<b>Ada</b>')).toBeInTheDocument();
    expect(container.querySelector('b')).toBeNull();
  });

  it('replaces the lobby with the slide, keeping one h1', () => {
    join();

    latestSocket().send('state', slideState());

    expect(screen.queryByText("You're in")).not.toBeInTheDocument();
    expect(screen.getByText('Look at the screen')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Welcome' })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });

  it('changes nothing for blank, banner and join lock', () => {
    const { container } = join(slideState({ seq: 2 }));
    const before = container.innerHTML;

    latestSocket().send('state', {
      ...slideState({ seq: 3 }),
      blank: true,
      bannerVisible: false,
      joinLocked: true,
    });

    expect(container.innerHTML).toBe(before);
  });

  it('shows the out of date message for an unknown slide type and recovers', () => {
    join(slideState({ type: 'from-the-future' }));

    expect(screen.getByText(OUT_OF_DATE)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();

    latestSocket().send('state', slideState({ seq: 3 }));

    expect(screen.queryByText(OUT_OF_DATE)).not.toBeInTheDocument();
  });

  it('keeps the last slide and offers a reload after an invalid state', async () => {
    const reload = vi.fn();
    vi.stubGlobal('window', Object.create(window, { location: { value: { reload } } }));
    join(slideState());
    latestSocket().send('state', { seq: 9 });

    expect(screen.getByRole('heading', { level: 2, name: 'Welcome' })).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Reload' }));

    expect(reload).toHaveBeenCalledOnce();
  });

  it('shows the banner over the last screen until the next state', () => {
    join(slideState());

    latestSocket().drop();

    expect(document.querySelector('.live-banner')).toHaveTextContent('Reconnecting...');
    expect(screen.getByText('Look at the screen')).toBeInTheDocument();

    act(() => void window.dispatchEvent(new Event('online')));
    latestSocket().accept(slideState());

    expect(document.querySelector('.live-banner')).toBeNull();
  });
});

describe('LivePage announcements', () => {
  it('announces slide and phase changes once, without moving focus', () => {
    join();
    expect(announced()).toBe('');

    latestSocket().send('state', slideState({ index: 1 }));
    expect(announced()).toBe('Slide 2 of 3: Welcome');
    expect(document.body).toHaveFocus();

    latestSocket().send('state', slideState({ seq: 3, index: 1, phase: 'open' }));
    expect(announced()).toBe('Answers are open');

    latestSocket().send('state', slideState({ seq: 4, index: 1, phase: 'closed' }));
    expect(announced()).toBe('Answers are closed');

    latestSocket().send('state', slideState({ seq: 5, index: 1, phase: 'results' }));
    expect(announced()).toBe('Results are in');
  });

  it.each([
    [{ title: 'Welcome' }, 'Slide 2 of 3: Welcome. Answers are open'],
    [{ title: '' }, 'Slide 2 of 3. Answers are open'],
  ])('says slide and open answers together for %j', (config, message) => {
    join();

    latestSocket().send(
      'state',
      slideState({ slideId: SLIDE_TWO, index: 1, config, phase: 'open' }),
    );

    expect(announced()).toBe(message);
  });

  it('announces the drop and the return, not the unchanged slide', () => {
    join(slideState());
    expect(announced()).toBe('Slide 1 of 3: Welcome');

    latestSocket().drop();
    expect(announced()).toBe('Reconnecting...');

    act(() => void window.dispatchEvent(new Event('online')));
    latestSocket().accept(slideState());
    expect(announced()).toBe('Connected again');
  });

  it.each([
    [
      'another slide',
      slideState({ seq: 3, slideId: SLIDE_TWO, index: 1 }),
      'Connected again. Slide 2 of 3: Welcome',
    ],
    [
      'another phase',
      slideState({ seq: 3, phase: 'closed' }),
      'Connected again. Answers are closed',
    ],
  ])('says both after a reconnect to %s', (_name, state, message) => {
    join(slideState());
    latestSocket().drop();

    act(() => void window.dispatchEvent(new Event('online')));
    latestSocket().accept(state);

    expect(announced()).toBe(message);
  });

  it('keeps the countdown out of the page live region', () => {
    join(slideState({ phase: 'open', deadline: SERVER_NOW + 8000 }));

    expect(screen.getByText('Time left')).toBeInTheDocument();
    expect(screen.getByTestId('countdown-announcer')).toHaveTextContent('8 seconds left');
    expect(announced()).toBe('Slide 1 of 3: Welcome. Answers are open');
  });
});

describe('LivePage answer states', () => {
  const fixture = (options: Parameters<typeof slideState>[0]) =>
    slideState({ type: 'fixture', ...options });

  function open(state: unknown) {
    const rendered = renderApp(PATH, fixtureRoutes);
    latestSocket().accept(state);
    return rendered;
  }

  it.each([
    ['idle', 'x', []],
    ['open', null, []],
    ['open', 'x', ['Answer received']],
    ['closed', null, ['Answers are closed']],
    ['closed', 'x', ['Answers are closed', 'Answer received']],
    ['results', null, ['Results are in']],
    ['results', 'x', ['Results are in']],
  ] as const)('phase %s with answer %s adds %j', (phase, response, texts) => {
    open(fixture({ phase, response }));

    const shown = [...document.querySelectorAll('#main p:not([role])')]
      .map((node) => node.textContent)
      .filter((text) => !text?.startsWith('view:'));
    expect(shown).toEqual(texts);
  });

  it('gives the view results and feedback of the current slide only in phase results', () => {
    open(fixture({ phase: 'closed' }));
    latestSocket().send('results', { slideId: SLIDE_ONE, results: 7 });
    latestSocket().send('feedback', { slideId: SLIDE_ONE, feedback: 'ok' });
    expect(view()).toBe('view:{"answer":null,"sending":false,"results":null,"feedback":null}');

    latestSocket().send('state', fixture({ seq: 3, phase: 'results' }));

    expect(view()).toBe('view:{"answer":null,"sending":false,"results":7,"feedback":"ok"}');
  });

  it('does not show results or feedback of another slide', () => {
    open(fixture({ phase: 'results' }));

    latestSocket().send('results', { slideId: SLIDE_TWO, results: 7 });
    latestSocket().send('feedback', { slideId: SLIDE_TWO, feedback: 'ok' });

    expect(view()).toBe('view:{"answer":null,"sending":false,"results":null,"feedback":null}');
  });

  it('shows the sent answer once acknowledged', async () => {
    open(fixture({ phase: 'open' }));

    await userEvent.setup().click(screen.getByRole('button', { name: 'Choose A' }));
    expect(view()).toContain('"sending":true');
    await latestSocket().emitted[0]!.reply({ ok: true });

    expect(screen.getByText('Answer received')).toBeInTheDocument();
    expect(view()).toContain('"answer":"A"');
  });

  it.each([
    ['answers_closed', 'Answers are closed, so this answer was not counted.'],
    ['not_current_slide', 'The host moved on, so this answer was not counted.'],
    ['already_answered', 'You already answered this slide.'],
    ['invalid_response', 'This answer is not valid. Check it and try again.'],
    ['rate_limited', 'Too many attempts. Wait a moment and try again.'],
    ['forbidden', 'Your answer was not sent. Try again.'],
  ])('shows the alert for %s without a dismiss button', async (error, message) => {
    open(fixture({ phase: 'open' }));

    await userEvent.setup().click(screen.getByRole('button', { name: 'Choose A' }));
    await latestSocket().emitted[0]!.reply({ ok: false, error });

    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(screen.getByRole('alert').querySelector('button')).toBeNull();
    expect(await violations()).toEqual([]);
  });

  it('shows no alert on the next slide when the earlier answer fails', async () => {
    open(fixture({ phase: 'open' }));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Choose A' }));
    latestSocket().send('state', fixture({ seq: 3, slideId: SLIDE_TWO, index: 1, phase: 'open' }));

    await latestSocket().emitted[0]!.reply({ ok: false, error: 'not_current_slide' });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows the closed message when the phase is not open', async () => {
    open(fixture({ phase: 'closed' }));

    await userEvent.setup().click(screen.getByRole('button', { name: 'Choose A' }));

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Answers are closed, so this answer was not counted.',
    );
    expect(latestSocket().emitted).toEqual([]);
  });

  it('says the answer was not sent while disconnected', async () => {
    open(fixture({ phase: 'open' }));
    latestSocket().drop();

    await userEvent.setup().click(screen.getByRole('button', { name: 'Choose A' }));

    expect(screen.getByRole('alert')).toHaveTextContent('Your answer was not sent. Try again.');
  });
});

describe('LivePage status area', () => {
  it('has no docked status area on a content slide, and an empty confirmation region', () => {
    join(slideState({ phase: 'open' }));

    expect(document.querySelector('.live-dock')).toBeNull();
    expect(screen.queryByText('Answer received')).not.toBeInTheDocument();
  });

  it('docks alerts and confirmation, and pins the time, on a slide that takes answers', () => {
    join(slideState({ type: 'quiz', phase: 'open', deadline: SERVER_NOW + 30_000 }));

    expect(document.querySelector('.live-dock [role="status"]')).toBeInTheDocument();
    expect(document.querySelector('.stage__time')).toContainElement(screen.getByText('0:30'));
  });
});

describe('LivePage removed, ended and not joined', () => {
  const REMOVED = 'You were removed from this session';
  const ENDED = 'This session has ended';

  it.each([
    ['event', () => latestSocket().send('removed', {})],
    ['connect_error', () => latestSocket().refuse('participant_removed')],
  ])('replaces the screen after removal by %s and focuses the heading', (_name, remove) => {
    window.localStorage.setItem(MARKER, '482913');
    join();

    remove();
    latestSocket().drop('io server disconnect');

    expect(heading()).toHaveTextContent(REMOVED);
    expect(heading()).toHaveFocus();
    expect(screen.queryByText("You're in")).not.toBeInTheDocument();
    expect(screen.queryByText('Reconnecting...')).not.toBeInTheDocument();
    expect(announced()).toBe('');
    expect(window.localStorage.getItem(MARKER)).toBe('482913');
  });

  it.each([
    ['ended host', () => latestSocket().send('ended', { reason: 'host' })],
    ['ended host_absent', () => latestSocket().send('ended', { reason: 'host_absent' })],
    ['ended max_duration', () => latestSocket().send('ended', { reason: 'max_duration' })],
    ['connect_error', () => latestSocket().refuse('session_ended')],
  ])('shows the end after %s, deletes the marker and focuses the heading', (_name, end) => {
    window.localStorage.setItem(MARKER, '482913');
    join();

    end();
    latestSocket().drop('io server disconnect');

    expect(heading()).toHaveTextContent(ENDED);
    expect(heading()).toHaveFocus();
    expect(screen.getByRole('link', { name: 'Join another session' })).toHaveAttribute(
      'href',
      '/join',
    );
    expect(window.localStorage.getItem(MARKER)).toBeNull();
    expect(screen.queryByText('Reconnecting...')).not.toBeInTheDocument();
  });

  it('returns a restored participant to the seat on the next visit', () => {
    const first = join();
    latestSocket().send('removed', {});
    first.unmount();

    join(slideState());

    expect(screen.getByText('Look at the screen')).toBeInTheDocument();
  });

  it('says "not joined" without a marker', () => {
    renderApp(PATH);

    latestSocket().refuse('unauthorized');

    expect(heading()).toHaveTextContent('You have not joined this session');
    expect(screen.getByRole('link', { name: 'Enter a code' })).toHaveAttribute('href', '/join');
  });

  it('opens no connection for an id that is not a UUID', () => {
    renderApp('/live/123');

    expect(heading()).toHaveTextContent('You have not joined this session');
    expect(sockets).toHaveLength(0);
  });

  it('returns to the join page with the notice and drops the marker', async () => {
    window.localStorage.setItem(MARKER, '482913');
    const { router } = renderApp(PATH);

    latestSocket().refuse('unauthorized');

    await waitFor(() => expect(router.state.location.pathname).toBe('/j/482913'));
    expect(router.state.location.state).toEqual({ rejoin: true });
    expect(router.state.historyAction).toBe('REPLACE');
    expect(window.localStorage.getItem(MARKER)).toBeNull();
    expect(sockets).toHaveLength(1);
  });
});

describe('LivePage accessibility', () => {
  it.each([
    ['lobby', () => latestSocket().accept(lobbyState())],
    [
      'slide with countdown',
      () => latestSocket().accept(slideState({ phase: 'open', deadline: SERVER_NOW + 8000 })),
    ],
    ['connecting', () => undefined],
    ['removed', () => latestSocket().refuse('participant_removed')],
    ['ended', () => latestSocket().refuse('session_ended')],
    ['not joined', () => latestSocket().refuse('unauthorized')],
    [
      'reconnecting and out of date',
      () => {
        latestSocket().accept(slideState({ type: 'x' }));
        latestSocket().drop();
      },
    ],
  ])('has one h1 and no violations: %s', async (_name, arrange) => {
    renderApp(PATH);

    arrange();

    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(await violations()).toEqual([]);
  });
});
