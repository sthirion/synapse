import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SHORTCUTS_KEY } from '../hooks/usePresenterShortcuts';
import {
  apiErrorResponse,
  bodiesSentTo,
  jsonResponse,
  pending,
  requestsTo,
  type Handler,
} from '../test/fetchMock';
import { fakeIo, latestSocket, openSockets, sockets } from '../test/fakeSocket';
import {
  DISPLAY_URL,
  END,
  GRACE_ID,
  JOHN_ID,
  LINK,
  READ,
  hostLobby,
  hostRoutes,
  hostSlide,
  openHost,
  participants,
  sessionBody,
  sessionRead,
  stubWidth,
} from '../test/hostFixtures';
import { SESSION_ID, SLIDE_ONE, SLIDE_TWO } from '../test/liveFixtures';
import { renderApp } from '../test/renderApp';
import { ACME_ID, workspace } from '../test/workspaceFixtures';

vi.mock('socket.io-client', () => ({
  io: (url: string, options: unknown) => fakeIo(url, options),
}));

const PATH = `/w/${ACME_ID}/s/${SESSION_ID}/present`;

beforeEach(() => {
  sockets.length = 0;
  window.localStorage.clear();
  stubWidth(true);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const button = (name: string) => screen.getByRole('button', { name });
const sent = () => latestSocket().emitted.map((item) => item.message);
const press = (key: string, init: Record<string, unknown> = {}, target: Element = document.body) =>
  fireEvent.keyDown(target, { key, ...init });

function renderPresenter(routes: Record<string, Handler> = {}) {
  const fetchMock = hostRoutes(routes);
  return { fetchMock, user: userEvent.setup(), ...renderApp(PATH) };
}

const heading = (name: string) => screen.findByRole('heading', { level: 1, name });

describe('opening the presenter view', () => {
  it('connects as host with the session id', async () => {
    const { socket } = await openHost();

    expect([socket.url, socket.options]).toEqual([
      '/live',
      { auth: { sessionId: SESSION_ID, role: 'host' }, forceNew: true, reconnection: false },
    ]);
  });

  it('sets the document title and keeps one socket and one h1 without workspace navigation', async () => {
    await openHost();

    expect(document.title).toBe('Presenter view: Team kick-off - Synapse');
    expect(openSockets()).toHaveLength(1);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.queryByRole('navigation', { name: 'Workspace' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to library' })).toHaveAttribute(
      'href',
      `/w/${ACME_ID}`,
    );
  });

  it.each([
    [
      '404 session_not_found',
      apiErrorResponse.bind(null, 404, 'session_not_found'),
      'Session not found',
    ],
    [
      '403 forbidden',
      apiErrorResponse.bind(null, 403, 'forbidden'),
      'You cannot control this session',
    ],
    ['an ended session', () => jsonResponse(200, sessionBody('ended')), 'This session has ended'],
    ['500', apiErrorResponse.bind(null, 500, 'internal_error'), 'We could not load this session.'],
  ])('shows its own focused screen for %s and opens no socket', async (_name, reply, text) => {
    renderPresenter({ [READ]: () => reply() });

    const title = await heading(text);

    expect(title).toHaveFocus();
    expect(screen.getByRole('link', { name: 'Back to library' })).toBeInTheDocument();
    expect(sockets).toHaveLength(0);
  });

  it('explains the not-host screen without the access notice and reads the workspace again', async () => {
    const { fetchMock } = renderPresenter({ [READ]: () => apiErrorResponse(403, 'forbidden') });

    await heading('You cannot control this session');

    expect(screen.getByText(/Only the host who started it can control it/)).toBeInTheDocument();
    await waitFor(() => expect(requestsTo(fetchMock, `GET /api/workspaces/${ACME_ID}`)).toBe(2));
    expect(screen.queryByText('Your access to this workspace changed.')).not.toBeInTheDocument();
  });

  it('shows the workspace not-found page to a removed host', async () => {
    let gone = false;
    renderPresenter({
      [`GET /api/workspaces/${ACME_ID}`]: () =>
        gone
          ? apiErrorResponse(404, 'workspace_not_found')
          : jsonResponse(200, { workspace: workspace() }),
      [READ]: () => {
        gone = true;
        return apiErrorResponse(404, 'workspace_not_found');
      },
    });

    expect(await heading('Workspace not found')).toBeInTheDocument();
    expect(sockets).toHaveLength(0);
  });

  it('sends a signed-out host to sign-in', async () => {
    const { router } = renderPresenter({
      [READ]: () => apiErrorResponse(401, 'unauthenticated'),
    });

    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));
  });

  it('reads again with "Try again"', async () => {
    let fail = true;
    const { user } = renderPresenter({
      [READ]: () =>
        fail ? apiErrorResponse(500, 'internal_error') : jsonResponse(200, sessionBody()),
    });
    await heading('We could not load this session.');
    fail = false;

    await user.click(button('Try again'));

    await waitFor(() => expect(sockets).toHaveLength(1));
  });

  it('does not loop on a refused handshake while the session can be read', async () => {
    const { user, fetchMock } = await openHost();

    latestSocket().refuse('unauthorized');

    expect(await heading('We could not connect to this session.')).toHaveFocus();
    expect(requestsTo(fetchMock, READ)).toBe(2);
    expect(openSockets()).toHaveLength(0);
    expect(sockets).toHaveLength(1);
    await user.click(button('Try again'));
    expect(sockets).toHaveLength(2);
  });

  it.each([
    ['403 forbidden', () => apiErrorResponse(403, 'forbidden'), 'You cannot control this session'],
    ['an ended session', () => jsonResponse(200, sessionBody('ended')), 'This session has ended'],
  ])('lets the second read decide after "unauthorized": %s', async (_name, reply, text) => {
    let refused = false;
    await openHost({
      routes: { [READ]: () => (refused ? reply() : jsonResponse(200, sessionBody())) },
    });
    refused = true;

    latestSocket().refuse('unauthorized');

    expect(await heading(text)).toBeInTheDocument();
  });

  it.each([
    ['host_absent', 'No host was connected for 30 minutes.'],
    ['max_duration', 'Sessions end 8 hours after they start.'],
  ])('replaces page and dialog when the session ends by %s', async (reason, text) => {
    const { user } = await openHost();
    await user.click(button('End session'));

    latestSocket().send('ended', { reason });

    expect(await heading('This session has ended')).toHaveFocus();
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(openSockets()).toHaveLength(0);
  });

  it('shows the ended screen on connect_error session_ended', async () => {
    await openHost();

    latestSocket().refuse('session_ended');

    expect(await heading('This session has ended')).toBeInTheDocument();
  });

  it('keeps the slide with a banner while reconnecting and shows the new one after', async () => {
    await openHost();
    vi.useFakeTimers();

    latestSocket().drop();
    expect(screen.getByText('Reconnecting...', { selector: '.live-banner' })).toBeInTheDocument();
    expect(screen.getByText('Slide 2 of 8')).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(6000));
    latestSocket().accept(hostSlide({ seq: 3, index: 2 }));

    expect(screen.getByText('Slide 3 of 8')).toBeInTheDocument();
    expect(document.querySelector('.live-banner')).toBeNull();
  });
});

describe('a narrow screen', () => {
  it('offers the remote and opens no socket', async () => {
    stubWidth(false);
    renderPresenter();

    expect(await screen.findByRole('link', { name: 'Open remote' })).toHaveAttribute(
      'href',
      `/w/${ACME_ID}/s/${SESSION_ID}/remote`,
    );
    expect(
      screen.getByText('The presenter view works best on a screen at least 1024 pixels wide.'),
    ).toBeInTheDocument();
    expect(sockets).toHaveLength(0);
  });

  it('shows the full view on request', async () => {
    stubWidth(false);
    const { user } = renderPresenter();

    await user.click(await screen.findByRole('button', { name: 'Show presenter view anyway' }));
    latestSocket().accept(hostLobby());

    expect(screen.getByRole('button', { name: 'Start' })).toBeInTheDocument();
  });

  it('never offers the remote for an ended session', async () => {
    stubWidth(false);
    renderPresenter({ [READ]: sessionRead('ended') });

    await heading('This session has ended');

    expect(screen.queryByRole('link', { name: 'Open remote' })).not.toBeInTheDocument();
  });

  it('keeps view and connection when an open window becomes narrower', async () => {
    const width = stubWidth(true);
    const { socket } = await openHost();

    act(() => width.resize(false));

    expect(screen.getByText('Slide 2 of 8')).toBeInTheDocument();
    expect(socket.closed).toBe(false);
  });
});

describe('contents', () => {
  it('shows the lobby with the grouped code, the next slide and "Start"', async () => {
    await openHost({ state: hostLobby() });

    // In the bar, and large with the QR code until the start.
    expect(screen.getAllByText('482 913')).toHaveLength(2);
    expect(screen.getByRole('img', { name: 'QR code to join this session' })).toBeInTheDocument();
    expect(screen.getByText('Waiting to start')).toBeInTheDocument();
    expect(screen.getByText('Welcome')).toBeInTheDocument();
    expect(button('Start')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Previous' })).not.toBeInTheDocument();
  });

  it('shows the slide, its image, notes, next title, phase and counts', async () => {
    const image = {
      url: `/api/live/sessions/${SESSION_ID}/images/66666666-6666-4666-8666-666666666661`,
      width: 10,
      height: 10,
      alt: 'A chart',
      decorative: false,
    };
    await openHost({ state: hostSlide({ notes: 'line one\n<b>two</b>', image, phase: 'open' }) });
    latestSocket().send('participants', participants([JOHN_ID, '<i>John</i>']));
    latestSocket().send('counts', { participants: 1, responses: 0 });

    expect(screen.getByText('Slide 2 of 8')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Agenda' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'A chart' })).toBeInTheDocument();
    expect(screen.getByText('Wrap-up')).toBeInTheDocument();
    expect(screen.getByText(/line one/).textContent).toBe('line one\n<b>two</b>');
    expect(screen.getByText('<i>John</i>')).toBeInTheDocument();
    expect(screen.getByText('Answers are open')).toBeInTheDocument();
    expect(screen.getByText('Participants: 1')).toBeInTheDocument();
    expect(screen.getByText('Answers: 0')).toBeInTheDocument();
  });

  it('shows the empty values: no notes, untitled next slide, numbers not yet received', async () => {
    await openHost({ state: hostSlide({ nextTitle: null, phase: 'closed' }) });

    expect(screen.getByText('No notes for this slide.')).toBeInTheDocument();
    expect(screen.getByText('Untitled slide')).toBeInTheDocument();
    expect(screen.getByText('Participants: -')).toBeInTheDocument();
    expect(screen.getByText('Answers: -')).toBeInTheDocument();
  });

  it('says that an idle slide takes no answers and hides the answer count', async () => {
    await openHost();

    expect(screen.getByText('This slide takes no answers')).toBeInTheDocument();
    expect(screen.queryByText(/^Answers:/)).not.toBeInTheDocument();
  });

  it('drops the counts of the earlier slide', async () => {
    await openHost({ state: hostSlide({ phase: 'open' }) });
    latestSocket().send('counts', { participants: 3, responses: 2 });

    latestSocket().send(
      'state',
      hostSlide({ seq: 3, index: 2, slideId: SLIDE_TWO, phase: 'open' }),
    );

    expect(screen.getByText('Answers: -')).toBeInTheDocument();
  });

  it('announces a slide once and no joining', async () => {
    await openHost({ state: hostLobby() });
    latestSocket().send('state', hostSlide({ index: 1 }));

    expect(screen.getByTestId('announcer')).toHaveTextContent('Slide 2 of 8: Agenda');
    latestSocket().send('participants', participants([JOHN_ID, 'John']));
    expect(screen.getByTestId('announcer')).toHaveTextContent('Slide 2 of 8: Agenda');
  });

  it('has no axe violations on a slide', async () => {
    await openHost({ state: hostSlide({ phase: 'open', slideId: SLIDE_ONE }) });
    latestSocket().send('participants', participants([JOHN_ID, 'John']));

    const results = await axe.run(document.body, {
      rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
    });

    expect(results.violations).toEqual([]);
  });
});

describe('commands', () => {
  it('sends "start" from the lobby', async () => {
    const { user } = await openHost({ state: hostLobby() });

    await user.click(button('Start'));

    expect(latestSocket().emitted).toMatchObject([{ event: 'control', message: { cmd: 'start' } }]);
  });

  it.each([
    ['Next', {}, { cmd: 'next' }],
    ['Previous', {}, { cmd: 'prev' }],
    ['Close answers', { phase: 'open' }, { cmd: 'closeAnswers' }],
    ['Reveal results', { phase: 'closed' }, { cmd: 'revealResults' }],
    ['Lock joining', {}, { cmd: 'setJoinLocked', locked: true }],
    ['Unlock joining', { extra: { joinLocked: true } }, { cmd: 'setJoinLocked', locked: false }],
    ['Show join banner', { extra: { bannerVisible: false } }, { cmd: 'setBanner', visible: true }],
    ['Hide join banner', {}, { cmd: 'setBanner', visible: false }],
    ['Blank big screen', {}, { cmd: 'setBlank', blank: true }],
    ['Show big screen', { extra: { blank: true } }, { cmd: 'setBlank', blank: false }],
  ] as const)('"%s" sends its command', async (name, options, message) => {
    const { user } = await openHost({ state: hostSlide(options) });

    await user.click(button(name));

    expect(sent()).toEqual([message]);
  });

  it('shows the texts of a locked and blanked session', async () => {
    await openHost({ state: hostSlide({ extra: { joinLocked: true, blank: true } }) });

    expect(screen.getByText('Joining is locked')).toBeInTheDocument();
    expect(screen.getByText('The big screen is blank')).toBeInTheDocument();
  });

  it('sends "goTo" with the 0-based index', async () => {
    const { user } = await openHost();

    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Go to slide' }),
      screen.getByRole('option', { name: '5' }),
    );
    await user.click(button('Go'));

    expect(sent()).toEqual([{ cmd: 'goTo', index: 4 }]);
  });

  it('does not send a second moving command before the ack', async () => {
    const { user } = await openHost();

    await user.click(button('Next'));
    await user.click(button('Next'));
    await user.click(button('Previous'));
    expect(sent()).toHaveLength(1);
    await latestSocket().emitted[0]!.reply({ ok: true });
    await user.click(button('Next'));

    expect(sent()).toHaveLength(2);
  });

  it.each([
    ['Previous', 0],
    ['Next', 7],
    ['Close answers', 1],
    ['Reveal results', 1],
  ])('keeps "%s" aria-disabled and silent', async (name, index) => {
    const { user } = await openHost({ state: hostSlide({ index }) });

    await user.click(button(name));

    expect(button(name)).toHaveAttribute('aria-disabled', 'true');
    expect(sent()).toEqual([]);
  });

  it('says on the last slide that it is the last', async () => {
    await openHost({ state: hostSlide({ index: 7 }) });

    expect(screen.getByText('This is the last slide.')).toBeInTheDocument();
  });

  it.each([
    [
      'invalid_command',
      'That is not possible now. The session may have changed on another device.',
    ],
    ['rate_limited', 'Too many commands. Wait a moment and try again.'],
    ['forbidden', 'You can no longer control this session.'],
    ['not_current_slide', 'Something went wrong. Try again.'],
    ['nonsense', 'Something went wrong. Try again.'],
  ])('keeps the slide and explains %s until the next command', async (error, message) => {
    const { user } = await openHost();

    await user.click(button('Next'));
    await latestSocket().emitted[0]!.reply({ ok: false, error });

    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(screen.getByText('Slide 2 of 8')).toBeInTheDocument();
    expect(sent()).toHaveLength(1);
    await user.click(button('Next'));
    expect(screen.getByRole('alert')).toBeEmptyDOMElement();
  });

  it('shows the ended screen for a command that answers session_ended', async () => {
    const { user, socket } = await openHost();

    await user.click(button('Next'));
    await socket.emitted[0]!.reply({ ok: false, error: 'session_ended' });

    expect(await heading('This session has ended')).toBeInTheDocument();
    expect(socket.closed).toBe(true);
  });

  it('leads from "forbidden" over the refused reconnect to the not-host screen', async () => {
    let demoted = false;
    const { user } = await openHost({
      routes: {
        [READ]: () =>
          demoted ? apiErrorResponse(403, 'forbidden') : jsonResponse(200, sessionBody()),
      },
    });
    await user.click(button('Next'));
    await latestSocket().emitted[0]!.reply({ ok: false, error: 'forbidden' });
    demoted = true;

    latestSocket().refuse('unauthorized');

    expect(await heading('You cannot control this session')).toBeInTheDocument();
  });

  it('says when nothing was sent', async () => {
    const { user } = await openHost();
    latestSocket().drop();

    await user.click(button('Next'));

    expect(screen.getByRole('alert')).toHaveTextContent('Not connected, so nothing was sent.');
  });

  it('gives up on an ack after 5 seconds', async () => {
    await openHost();
    vi.useFakeTimers();

    fireEvent.click(button('Next'));
    await act(() => vi.advanceTimersByTimeAsync(5000));

    expect(screen.getByRole('alert')).toHaveTextContent(
      'No confirmation received. Check the current slide before you try again.',
    );
    expect(sent()).toHaveLength(1);
  });

  it('opens the big screen in a window named for the session', async () => {
    const focus = vi.fn();
    const open = vi.spyOn(window, 'open').mockReturnValue({ focus } as unknown as Window);
    const { user } = await openHost();

    await user.click(button('Open big screen (new window)'));
    await user.click(button('Open big screen (new window)'));

    const call = [`/w/${ACME_ID}/s/${SESSION_ID}/screen`, `synapse-screen-${SESSION_ID}`];
    expect(open.mock.calls).toEqual([call, call]);
    expect(focus).toHaveBeenCalledTimes(2);
  });
});

describe('participant list', () => {
  const both = participants([JOHN_ID, 'John'], [GRACE_ID, 'Grace']);
  const removed = participants([JOHN_ID, 'John', 'removed'], [GRACE_ID, 'Grace']);

  async function openList() {
    const opened = await openHost();
    latestSocket().send('participants', both);
    return opened;
  }

  it.each([['after the ack'], ['before the ack']])(
    'moves a removed person, announces it and focuses the next one when the list arrives %s',
    async (order) => {
      const { user, socket } = await openList();

      await user.click(button('Remove John'));
      if (order === 'after the ack') await socket.emitted[0]!.reply({ ok: true });
      socket.send('participants', removed);

      expect(sent()).toEqual([{ cmd: 'removeParticipant', participantId: JOHN_ID }]);
      expect(screen.getByRole('heading', { name: 'Removed (1)' })).toBeInTheDocument();
      expect(screen.getByText('John was removed.')).toBeInTheDocument();
      expect(button('Remove Grace')).toHaveFocus();
    },
  );

  it('focuses the list heading when there is no next person', async () => {
    const { user, socket } = await openList();

    await user.click(button('Remove Grace'));
    socket.send('participants', participants([JOHN_ID, 'John'], [GRACE_ID, 'Grace', 'removed']));

    expect(screen.getByRole('heading', { name: 'Participants' })).toHaveFocus();
  });

  it('restores a person', async () => {
    const { user, socket } = await openList();
    socket.send('participants', removed);

    await user.click(button('Restore John'));
    socket.send('participants', both);

    expect(sent()).toEqual([{ cmd: 'restoreParticipant', participantId: JOHN_ID }]);
    expect(screen.getByText('John was restored.')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /^Removed/ })).not.toBeInTheDocument();
  });

  it('leaves the list and explains a refused removal', async () => {
    const { user, socket } = await openList();

    await user.click(button('Remove John'));
    await socket.emitted[0]!.reply({ ok: false, error: 'invalid_command' });

    expect(button('Remove John')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('That is not possible now.');
    expect(screen.queryByText('John was removed.')).not.toBeInTheDocument();
  });

  it.each([
    ['Nobody has joined yet.', participants()],
    ['No active participants.', participants([JOHN_ID, 'John', 'removed'])],
  ])('says "%s"', async (text, list) => {
    const { socket } = await openHost();

    socket.send('participants', list);

    expect(screen.getByText(text)).toBeInTheDocument();
  });
});

describe('keyboard and clicker', () => {
  it.each([
    ['ArrowRight', { cmd: 'next' }],
    ['PageDown', { cmd: 'next' }],
    ['ArrowLeft', { cmd: 'prev' }],
    ['PageUp', { cmd: 'prev' }],
    ['b', { cmd: 'setBlank', blank: true }],
    ['B', { cmd: 'setBlank', blank: true }],
  ])('sends the command of %s and stops the page from scrolling', async (key, message) => {
    await openHost();

    const scrolled = press(key);

    expect(sent()).toEqual([message]);
    expect(scrolled).toBe(false);
  });

  it('starts from the lobby', async () => {
    await openHost({ state: hostLobby() });

    press('PageDown');

    expect(sent()).toEqual([{ cmd: 'start' }]);
  });

  it.each([
    ['ArrowLeft', 0],
    ['ArrowRight', 7],
  ])('sends nothing for %s without a slide to go to', async (key, index) => {
    await openHost({ state: hostSlide({ index }) });

    press(key);

    expect(sent()).toEqual([]);
  });

  it.each([
    ['Ctrl', { ctrlKey: true }],
    ['Alt', { altKey: true }],
    ['Meta', { metaKey: true }],
    ['a held key', { repeat: true }],
  ])('ignores %s', async (_name, init) => {
    await openHost();

    press('b', init);

    expect(sent()).toEqual([]);
  });

  it('ignores keys in the slide choice and while a dialog is open', async () => {
    const { user } = await openHost();

    press('b', {}, screen.getByRole('combobox', { name: 'Go to slide' }));
    await user.click(button('End session'));
    press('b');

    expect(sent()).toEqual([]);
  });

  it.each([
    ['the checkbox', () => screen.getByRole('checkbox', { name: 'Use keyboard shortcuts' })],
    ['a button', () => button('End session')],
    ['a link', () => screen.getByRole('link', { name: 'Back to library' })],
  ])('works with the focus on %s', async (_name, target) => {
    await openHost();

    press('PageDown', {}, target());

    expect(sent()).toEqual([{ cmd: 'next' }]);
  });

  it('unblanks a blank big screen with B', async () => {
    await openHost({ state: hostSlide({ extra: { blank: true } }) });

    press('b');

    expect(sent()).toEqual([{ cmd: 'setBlank', blank: false }]);
  });

  it.each(['ArrowLeft', 'PageUp'])('sends nothing for %s in the lobby', async (key) => {
    await openHost({ state: hostLobby() });

    press(key);

    expect(sent()).toEqual([]);
  });

  it('has the checkbox on by default', async () => {
    await openHost();

    expect(screen.getByRole('checkbox', { name: 'Use keyboard shortcuts' })).toBeChecked();
  });

  it('can be turned off, remembers it and then lets the page scroll', async () => {
    const { user } = await openHost();

    await user.click(screen.getByRole('checkbox', { name: 'Use keyboard shortcuts' }));
    const scrolled = press('PageDown');

    expect(sent()).toEqual([]);
    expect(scrolled).toBe(true);
    expect(window.localStorage.getItem(SHORTCUTS_KEY)).toBe('off');
  });

  it('starts switched off when that was the choice', async () => {
    window.localStorage.setItem(SHORTCUTS_KEY, 'off');
    await openHost();

    expect(screen.getByRole('checkbox', { name: 'Use keyboard shortcuts' })).not.toBeChecked();
  });
});

describe('answer controls by phase', () => {
  it('sends "revealResults" while answers are open', async () => {
    const { user } = await openHost({ state: hostSlide({ phase: 'open' }) });

    await user.click(button('Reveal results'));

    expect(sent()).toEqual([{ cmd: 'revealResults' }]);
  });

  it.each([
    ['Close answers', 'closed'],
    ['Close answers', 'results'],
    ['Reveal results', 'results'],
  ] as const)('keeps "%s" silent in %s', async (name, phase) => {
    const { user } = await openHost({ state: hostSlide({ phase }) });

    await user.click(button(name));

    expect(button(name)).toHaveAttribute('aria-disabled', 'true');
    expect(sent()).toEqual([]);
  });
});

describe('moving lock', () => {
  it('holds after "Start"', async () => {
    const { user, socket } = await openHost({ state: hostLobby() });
    await user.click(button('Start'));
    socket.send('state', hostSlide());

    await user.click(button('Next'));

    expect(sent()).toEqual([{ cmd: 'start' }]);
  });

  it('holds after "Go"', async () => {
    const { user } = await openHost();

    await user.click(button('Go'));
    await user.click(button('Next'));

    expect(sent()).toEqual([{ cmd: 'goTo', index: 1 }]);
  });
});

describe('the slide choice', () => {
  const choice = () => screen.getByRole('combobox', { name: 'Go to slide' });

  async function chooseFive() {
    const opened = await openHost();
    await opened.user.selectOptions(choice(), screen.getByRole('option', { name: '5' }));
    await opened.user.click(button('Go'));
    return opened;
  }

  it('returns to the current slide once "Go" succeeded', async () => {
    const { socket } = await chooseFive();

    await socket.emitted[0]!.reply({ ok: true });

    expect(choice()).toHaveValue('1');
  });

  it('keeps the choice after a refused "Go"', async () => {
    const { socket } = await chooseFive();

    await socket.emitted[0]!.reply({ ok: false, error: 'rate_limited' });

    expect(choice()).toHaveValue('4');
  });

  it('keeps the choice when nothing was sent', async () => {
    const { user, socket } = await openHost();
    socket.drop();
    await user.selectOptions(choice(), screen.getByRole('option', { name: '5' }));

    await user.click(button('Go'));

    expect(choice()).toHaveValue('4');
  });
});

describe('focus after a button that leaves', () => {
  it('goes to "Next" after "Start"', async () => {
    const { user, socket } = await openHost({ state: hostLobby() });

    await user.click(button('Start'));
    socket.send('state', hostSlide());

    expect(button('Next')).toHaveFocus();
  });

  it('stays where the host moved it meanwhile', async () => {
    const { user, socket } = await openHost({ state: hostLobby() });
    await user.click(button('Start'));
    button('End session').focus();

    socket.send('state', hostSlide());

    expect(button('End session')).toHaveFocus();
  });

  it('is not moved by a start from another device', async () => {
    const { socket } = await openHost({ state: hostLobby() });

    socket.send('state', hostSlide());

    expect(document.body).toHaveFocus();
  });

  it('goes to the page heading after "Show presenter view anyway"', async () => {
    stubWidth(false);
    const { user } = renderPresenter();

    await user.click(await screen.findByRole('button', { name: 'Show presenter view anyway' }));
    latestSocket().accept(hostLobby());

    expect(screen.getByRole('heading', { level: 1, name: 'Team kick-off' })).toHaveFocus();
  });

  it('is not moved to the heading on a wide screen', async () => {
    await openHost();

    expect(document.body).toHaveFocus();
  });
});

describe('the second read after "unauthorized"', () => {
  async function refuseWith(reply: Handler, routes: Record<string, Handler> = {}) {
    let refused = false;
    const opened = await openHost({
      routes: {
        [READ]: (init) => (refused ? reply(init) : jsonResponse(200, sessionBody())),
        ...routes,
      },
    });
    refused = true;
    latestSocket().refuse('unauthorized');
    return opened;
  }

  it('sends a signed-out host to sign-in', async () => {
    const { router } = await refuseWith(() => apiErrorResponse(401, 'unauthenticated'));

    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));
  });

  it('shows the workspace not-found page to a removed host', async () => {
    let gone = false;
    await refuseWith(
      () => {
        gone = true;
        return apiErrorResponse(404, 'workspace_not_found');
      },
      {
        [`GET /api/workspaces/${ACME_ID}`]: () =>
          gone
            ? apiErrorResponse(404, 'workspace_not_found')
            : jsonResponse(200, { workspace: workspace() }),
      },
    );

    expect(await heading('Workspace not found')).toBeInTheDocument();
  });
});

describe('display link', () => {
  const linkRoute: Handler = () => jsonResponse(200, { url: DISPLAY_URL });
  const full = () => `${window.location.origin}${DISPLAY_URL}`;

  async function openDialog(reply: Handler = linkRoute) {
    const opened = await openHost({ routes: { [LINK]: reply } });
    await opened.user.click(button('Copy display link'));
    return opened;
  }

  const confirm = () => button('Create and copy');

  it('creates one link with an empty body and copies it with the origin', async () => {
    const { user, fetchMock } = await openDialog();
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();

    await user.click(confirm());

    expect(await screen.findByText('Display link copied.')).toBeInTheDocument();
    expect(write).toHaveBeenCalledWith(full());
    expect(requestsTo(fetchMock, LINK)).toBe(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(button('Copy display link')).toHaveFocus();
    expect(JSON.stringify({ ...window.localStorage })).not.toContain('ddd');
  });

  it('shows the link when the clipboard refuses and copies it without a new request', async () => {
    const { user, fetchMock } = await openDialog();
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('no'));

    await user.click(confirm());
    const field = await screen.findByRole('textbox', { name: 'Copy this link.' });

    expect(field).toHaveValue(full());
    expect(field).toHaveAttribute('readonly');
    expect(button('Close')).toBeInTheDocument();
    write.mockResolvedValue();
    await user.click(button('Copy'));
    expect(await screen.findByText('Display link copied.')).toBeInTheDocument();
    expect(requestsTo(fetchMock, LINK)).toBe(1);
  });

  it.each([
    ['a server error', () => apiErrorResponse(500, 'internal_error')],
    ['a network failure', () => Promise.reject(new TypeError('offline'))],
    ['another code', () => apiErrorResponse(429, 'rate_limited')],
  ])('says that the link could not be created after %s', async (_name, reply) => {
    const { user } = await openDialog(reply);

    await user.click(confirm());

    expect(await screen.findByText('The link could not be created. Try again.')).toBeVisible();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('sends an empty object', async () => {
    const { user, fetchMock } = await openDialog();

    await user.click(confirm());

    expect(bodiesSentTo(fetchMock, LINK)).toEqual([{}]);
  });

  it('creates one link for two presses', async () => {
    const { user, fetchMock } = await openDialog(pending);

    await user.click(confirm());
    await user.click(button('Creating...'));

    expect(requestsTo(fetchMock, LINK)).toBe(1);
  });

  it('keeps the link selected when the clipboard refuses again', async () => {
    const { user } = await openDialog();
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('no'));
    await user.click(confirm());
    const field = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Copy this link.' });
    field.setSelectionRange(0, 0);

    await user.click(button('Copy'));

    expect([field.selectionStart, field.selectionEnd]).toEqual([0, full().length]);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('sends nothing when cancelled', async () => {
    const { user, fetchMock } = await openDialog();

    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));

    expect(requestsTo(fetchMock, LINK)).toBe(0);
  });

  it.each([
    ['409 session_ended', 409, 'session_ended', 'This session has ended'],
    ['403 forbidden', 403, 'forbidden', 'You cannot control this session'],
  ])('replaces the dialog on %s', async (_name, status, code, text) => {
    const { user } = await openDialog(() => apiErrorResponse(status, code));

    await user.click(confirm());

    expect(await heading(text)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('sends a signed-out host to sign-in', async () => {
    const { user, router } = await openDialog(() => apiErrorResponse(401, 'unauthenticated'));

    await user.click(confirm());

    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));
  });
});

describe('end session', () => {
  const ended: Handler = () => jsonResponse(200, sessionBody('ended'));

  async function confirmEnd(reply: Handler, { drop = false } = {}) {
    const opened = await openHost({ routes: { [END]: reply } });
    if (drop) latestSocket().drop();
    await opened.user.click(button('End session'));
    const dialog = screen.getByRole('dialog', { name: 'End this session?' });
    await opened.user.click(within(dialog).getByRole('button', { name: 'End session' }));
    return opened;
  }

  it('ends over HTTP, also while reconnecting, and does not reconnect', async () => {
    const { fetchMock } = await confirmEnd(ended, { drop: true });

    expect(await heading('This session has ended')).toBeInTheDocument();
    expect(requestsTo(fetchMock, END)).toBe(1);
    expect(openSockets()).toHaveLength(0);
    expect(latestSocket().emitted).toEqual([]);
  });

  it('sends an empty object', async () => {
    const { fetchMock } = await confirmEnd(ended);

    expect(bodiesSentTo(fetchMock, END)).toEqual([{}]);
  });

  it('shows the workspace not-found page to a removed host, without the dialog', async () => {
    let gone = false;
    const { user } = await openHost({
      routes: {
        [`GET /api/workspaces/${ACME_ID}`]: () =>
          gone
            ? apiErrorResponse(404, 'workspace_not_found')
            : jsonResponse(200, { workspace: workspace() }),
        [END]: () => {
          gone = true;
          return apiErrorResponse(404, 'workspace_not_found');
        },
      },
    });
    await user.click(button('End session'));

    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'End session' }),
    );

    expect(await heading('Workspace not found')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('sends nothing when cancelled and returns the focus', async () => {
    const { user, fetchMock } = await openHost();
    await user.click(button('End session'));

    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));

    expect(requestsTo(fetchMock, END)).toBe(0);
    expect(button('End session')).toHaveFocus();
  });

  it.each([
    ['a server error', () => apiErrorResponse(500, 'internal_error')],
    ['a network failure', () => Promise.reject(new TypeError('offline'))],
  ])('keeps the dialog after %s', async (_name, reply) => {
    await confirmEnd(reply);

    expect(await screen.findByText('The session could not be ended. Try again.')).toBeVisible();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it.each([
    ['forbidden', 403, 'You cannot control this session'],
    ['session_not_found', 404, 'Session not found'],
  ])('applies the access failure %s', async (code, status, text) => {
    await confirmEnd(() => apiErrorResponse(status, code));

    expect(await heading(text)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
