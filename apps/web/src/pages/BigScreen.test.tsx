import { createSlideRegistry, content, defineSlideType, type SlideRegistry } from '@synapse/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { create } from 'qrcode';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createRoutes } from '../routes';
import { contentLiveViews } from '../slides/content/contentLiveViews';
import { defineSlideLiveViews, type BigScreenProps } from '../slides/defineSlideLiveViews';
import { createSlideLiveViewRegistry } from '../slides/liveRegistry';
import { BigScreenShell } from '../components/bigscreen/BigScreenShell';
import { DISPLAY_TOKEN, EXCHANGE, displayLobby, displaySlide } from '../test/bigScreenFixtures';
import { fakeIo, latestSocket, openSockets, sockets } from '../test/fakeSocket';
import {
  apiErrorResponse,
  installFetch,
  jsonResponse,
  pending,
  signedInPerson,
  signedOut,
} from '../test/fetchMock';
import { hostLobby, hostSlide, participants } from '../test/hostFixtures';
import { IMAGE_ID, SERVER_NOW, SESSION_ID, SLIDE_ONE, SLIDE_TWO } from '../test/liveFixtures';
import { renderApp } from '../test/renderApp';
import { ACME_ID, ada } from '../test/workspaceFixtures';
import { DisplayPage } from './DisplayPage';
import { ScreenPage } from './ScreenPage';

vi.mock('socket.io-client', () => ({
  io: (url: string, options: unknown) => fakeIo(url, options),
}));

const HOST_PATH = `/w/${ACME_ID}/s/${SESSION_ID}/screen`;
const DISPLAY_PATH = `/display/${DISPLAY_TOKEN}`;
const RECONNECTING = 'Reconnecting...';
const REFUSAL = "Full screen is not available. Use your browser's own full-screen mode.";

const exchanged = () => jsonResponse(200, { sessionId: SESSION_ID });
const h1 = () => screen.getByRole('heading', { level: 1 });
const onlyOneH1 = () => expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);

async function connected() {
  await screen.findByRole('heading', { name: 'Connecting to the session...' });
  await waitFor(() => expect(sockets.length).toBeGreaterThan(0));
  return latestSocket();
}

async function openHostScreen(path = HOST_PATH) {
  const fetchMock = installFetch({ 'GET /api/me': signedInPerson(ada) });
  const rendered = renderApp(path);
  return { fetchMock, socket: await connected(), ...rendered };
}

async function openDisplayScreen() {
  const fetchMock = installFetch({ [EXCHANGE]: exchanged });
  const rendered = renderApp(DISPLAY_PATH);
  return { fetchMock, socket: await connected(), ...rendered };
}

const listed = () => screen.queryAllByRole('listitem').map((item) => item.textContent);

function people(...names: string[]) {
  return { count: names.length, list: names.map((nickname) => ({ nickname })) };
}

/** The dark modules `qrcode` makes for `value`, as the drawn path lists them. */
function expectedPath(value: string): string {
  const { modules } = create(value, { errorCorrectionLevel: 'M' });
  let path = '';
  for (let y = 0; y < modules.size; y += 1) {
    for (let x = 0; x < modules.size; x += 1) {
      if (modules.data[y * modules.size + x]) path += `M${x + 4} ${y + 4}h1v1h-1z`;
    }
  }
  return path;
}

beforeEach(() => {
  sockets.length = 0;
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  for (const name of ['fullscreenEnabled', 'fullscreenElement', 'exitFullscreen']) {
    Reflect.deleteProperty(document, name);
  }
  Reflect.deleteProperty(document.documentElement, 'requestFullscreen');
});

describe('host big screen', () => {
  it('connects as host without the app header, navigation or a workspace request', async () => {
    const { socket, fetchMock } = await openHostScreen(`/w/not-a-workspace/s/${SESSION_ID}/screen`);

    socket.accept(hostLobby());

    expect(socket.options).toMatchObject({ auth: { sessionId: SESSION_ID, role: 'host' } });
    expect(h1()).toHaveTextContent('Team kick-off');
    expect(screen.queryByRole('banner')).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.getByRole('main')).toContainElement(h1());
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/me']);
    expect(document.title).toBe('Team kick-off - Big screen - Synapse');
  });

  it('sends a signed-out visitor to sign in and back', async () => {
    installFetch({ 'GET /api/me': signedOut });

    const { router } = renderApp(HOST_PATH);

    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));
    expect(router.state.location.search).toBe(`?next=${encodeURIComponent(HOST_PATH)}`);
    expect(sockets).toHaveLength(0);
  });

  it('shows one heading while the sign-in check runs and when it fails', async () => {
    installFetch({ 'GET /api/me': pending });
    const first = renderApp(HOST_PATH);
    expect(await screen.findByRole('heading', { level: 1, name: 'Loading...' })).toBeVisible();
    onlyOneH1();
    first.unmount();

    installFetch({ 'GET /api/me': () => apiErrorResponse(500, 'internal_error') });
    renderApp(HOST_PATH);

    expect(await screen.findByRole('alert')).toHaveTextContent('We could not check your session.');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    onlyOneH1();
    expect(document.title).toBe('We could not check your session. - Synapse');
  });

  it('checks again on request and then connects', async () => {
    installFetch({ 'GET /api/me': () => apiErrorResponse(500, 'internal_error') });
    renderApp(HOST_PATH);
    await screen.findByRole('alert');

    installFetch({ 'GET /api/me': signedInPerson(ada) });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));

    const socket = await connected();
    expect(socket.options).toMatchObject({ auth: { sessionId: SESSION_ID, role: 'host' } });
  });

  function expectCannotOpen() {
    expect(h1()).toHaveTextContent('You cannot open this big screen');
    expect(h1()).toHaveFocus();
    expect(
      screen.getByText(
        'Only the host who started this session can open it here. On another PC, use a display link.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to your workspaces' })).toHaveAttribute(
      'href',
      '/w',
    );
  }

  it('cannot be opened when the handshake refuses, and does not reconnect', async () => {
    const { socket } = await openHostScreen();

    socket.refuse('unauthorized');

    expectCannotOpen();
    expect(openSockets()).toHaveLength(0);
    expect(sockets).toHaveLength(1);
  });

  it('cannot be opened any more when an open page is refused on reconnect', async () => {
    const { socket } = await openHostScreen();
    socket.accept(hostLobby());
    vi.useFakeTimers();
    try {
      socket.drop();
      act(() => vi.advanceTimersByTime(1000));
      latestSocket().refuse('unauthorized');
      act(() => vi.advanceTimersByTime(10_000));
    } finally {
      vi.useRealTimers();
    }

    expectCannotOpen();
    expect(screen.queryByText('482 913')).not.toBeInTheDocument();
    expect(screen.queryByText(RECONNECTING)).not.toBeInTheDocument();
    expect(sockets).toHaveLength(2);
  });

  it('makes no connection for a session id that is no UUID', async () => {
    installFetch({ 'GET /api/me': signedInPerson(ada) });

    renderApp(`/w/${ACME_ID}/s/nope/screen`);

    await screen.findByRole('heading', { name: 'You cannot open this big screen' });
    expectCannotOpen();
    expect(sockets).toHaveLength(0);
  });
});

describe('display link', () => {
  it('exchanges the token once and connects as display', async () => {
    const fetchMock = installFetch({ [EXCHANGE]: exchanged });
    renderApp(DISPLAY_PATH);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Opening the big screen...' }),
    ).toBeVisible();

    const socket = await connected();
    socket.accept(displayLobby());

    expect(socket.options).toMatchObject({ auth: { sessionId: SESSION_ID, role: 'display' } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ token: DISPLAY_TOKEN }));
    expect(h1()).toHaveTextContent('Team kick-off');
    expect(document.title).not.toContain(DISPLAY_TOKEN);
    expect(document.body.innerHTML).not.toContain(DISPLAY_TOKEN);
    expect(JSON.stringify(window.localStorage)).not.toContain(DISPLAY_TOKEN);
    expect(JSON.stringify(window.sessionStorage)).not.toContain(DISPLAY_TOKEN);
  });

  it('exchanges the token again after a reload', async () => {
    const first = await openDisplayScreen();
    first.unmount();

    const second = await openDisplayScreen();

    expect(second.fetchMock).toHaveBeenCalledTimes(1);
  });

  it('sends no request for a malformed token', async () => {
    const fetchMock = installFetch({});

    renderApp('/display/abc');

    expect(
      await screen.findByRole('heading', { name: 'This display link does not work' }),
    ).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(sockets).toHaveLength(0);
  });

  it.each([
    [404, 'session_not_found'],
    [400, 'validation_failed'],
  ])('says the link does not work after %i %s', async (status, code) => {
    const fetchMock = installFetch({ [EXCHANGE]: () => apiErrorResponse(status, code) });

    renderApp(DISPLAY_PATH);

    expect(
      await screen.findByRole('heading', { name: 'This display link does not work' }),
    ).toBeVisible();
    expect(
      screen.getByText(
        'The session has ended or the host made a new link. Ask the host for the current link.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  const failures = [
    [
      'a rate limit',
      () => apiErrorResponse(429, 'rate_limited'),
      'Too many attempts. Wait a minute and try again.',
    ],
    [
      'a server error',
      () => apiErrorResponse(500, 'internal_error'),
      'We could not open the big screen.',
    ],
    [
      'a network failure',
      () => Promise.reject(new TypeError('offline')),
      'We could not open the big screen.',
    ],
    ['an unreadable answer', () => jsonResponse(200, {}), 'We could not open the big screen.'],
  ] as const;

  it.each(failures)('retries only on request after %s', async (_name, handler, message) => {
    let answer: () => Response | Promise<Response> = handler;
    const fetchMock = installFetch({ [EXCHANGE]: () => answer() });
    renderApp(DISPLAY_PATH);

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    onlyOneH1();
    act(() => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('online'));
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    answer = exchanged;
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));

    await connected();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('replaces the whole screen when a new link was made, and stops', async () => {
    const { socket } = await openDisplayScreen();
    socket.accept(displayLobby());
    socket.send('participants', people('Ada'));
    vi.useFakeTimers();
    try {
      socket.drop();
      expect(screen.getByRole('status')).toHaveTextContent(RECONNECTING);
      act(() => vi.advanceTimersByTime(1000));
      latestSocket().refuse('unauthorized');
      act(() => vi.advanceTimersByTime(10_000));
    } finally {
      vi.useRealTimers();
    }

    expect(h1()).toHaveTextContent('This display link does not work');
    expect(screen.queryByText('482 913')).not.toBeInTheDocument();
    expect(screen.queryByText('Ada')).not.toBeInTheDocument();
    expect(screen.queryByText(RECONNECTING)).not.toBeInTheDocument();
    expect(sockets).toHaveLength(2);
  });
});

describe.each([
  ['host', openHostScreen, hostSlide],
  ['display', openDisplayScreen, displaySlide],
] as const)('session end on the %s page', (_role, open, slide) => {
  it.each(['host', 'host_absent', 'max_duration'])(
    'replaces a blanked screen when ended arrives (%s)',
    async (reason) => {
      const { socket } = await open();
      socket.accept(slide({ extra: { blank: true } }));

      socket.send('ended', { reason });

      expect(h1()).toHaveTextContent('This session has ended');
      expect(document.title).toBe('This session has ended - Synapse');
      onlyOneH1();
      expect(openSockets()).toHaveLength(0);
    },
  );

  it('ends on the handshake answer and does not reconnect', async () => {
    const { socket } = await open();
    vi.useFakeTimers();
    try {
      socket.refuse('session_ended');
      act(() => vi.advanceTimersByTime(10_000));
    } finally {
      vi.useRealTimers();
    }

    expect(h1()).toHaveTextContent('This session has ended');
    expect(screen.queryByText(RECONNECTING)).not.toBeInTheDocument();
    expect(sockets).toHaveLength(1);
  });
});

describe('join area', () => {
  it('shows the grouped code, the address and the QR code of this origin', async () => {
    const { socket } = await openDisplayScreen();

    socket.accept(displayLobby({ joinCode: '004213' }));

    expect(screen.getByText('Join code')).toBeInTheDocument();
    expect(screen.getByText('004 213')).toBeInTheDocument();
    expect(screen.getByText('Join at')).toBeInTheDocument();
    expect(screen.getByText(`${window.location.host}/j/004213`)).toBeInTheDocument();
    const qr = screen.getByRole('img', { name: 'QR code to join this session' });
    const link = `${window.location.origin}/j/004213`;
    expect(qr.querySelector('path')).toHaveAttribute('d', expectedPath(link));
    const size = create(link, { errorCorrectionLevel: 'M' }).modules.size + 8;
    expect(qr).toHaveAttribute('viewBox', `0 0 ${size} ${size}`);
    expect(qr.querySelector('rect')).toHaveAttribute('fill', '#ffffff');
    expect(qr.querySelector('path')).toHaveAttribute('fill', '#000000');
  });

  it('adds that joining is locked and keeps the rest', async () => {
    const { socket } = await openDisplayScreen();

    socket.accept(displayLobby({ joinLocked: true }));

    expect(screen.getByText('Joining is locked')).toBeInTheDocument();
    expect(screen.getByText('482 913')).toBeInTheDocument();
    expect(screen.getByRole('img')).toBeInTheDocument();
  });

  it.each([
    ['lobby', (extra: Record<string, unknown>, seq: number) => displayLobby({ ...extra, seq })],
    ['slide', (extra: Record<string, unknown>, seq: number) => displaySlide({ extra, seq })],
  ])('is removed with the banner on the %s and returns', async (_name, state) => {
    const { socket } = await openDisplayScreen();

    socket.accept(state({ bannerVisible: false, joinLocked: true }, 2));

    for (const text of ['Join code', '482 913', 'Join at', 'Joining is locked']) {
      expect(screen.queryByText(text)).not.toBeInTheDocument();
    }
    expect(screen.queryByRole('img')).not.toBeInTheDocument();

    socket.send('state', state({ bannerVisible: true }, 3));

    expect(screen.getByText('482 913')).toBeInTheDocument();
  });
});

describe('lobby', () => {
  it('shows neither count nor waiting text before the participants arrive', async () => {
    const { socket } = await openDisplayScreen();
    socket.accept(displayLobby());

    expect(screen.queryByText(/participant/)).not.toBeInTheDocument();
    expect(screen.queryByText('Waiting for people to join')).not.toBeInTheDocument();

    socket.send('participants', people());
    expect(screen.getByText('Waiting for people to join')).toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();

    socket.send('participants', people('Ada'));
    expect(screen.getByText('1 participant')).toBeInTheDocument();
    expect(screen.queryByText('Waiting for people to join')).not.toBeInTheDocument();

    socket.send('participants', people('Ada', 'Grace'));
    expect(screen.getByText('2 participants')).toBeInTheDocument();
    expect(listed()).toEqual(['Grace', 'Ada']);
  });

  it('leaves out removed participants on the host page', async () => {
    const { socket } = await openHostScreen();
    socket.accept(hostLobby());

    socket.send('participants', participants([SLIDE_ONE, 'Ada'], [SLIDE_TWO, 'Bob', 'removed']));

    expect(screen.getByText('1 participant')).toBeInTheDocument();
    expect(listed()).toEqual(['Ada']);
  });

  it.each([
    [40, 0],
    [41, 1],
  ])('shows the 40 newest of %i names', async (total, hidden) => {
    const { socket } = await openDisplayScreen();
    socket.accept(displayLobby());

    socket.send('participants', people(...Array.from({ length: total }, (_, i) => `P${i}`)));

    expect(listed()).toHaveLength(40);
    expect(listed()[0]).toBe(`P${total - 1}`);
    expect(listed()[39]).toBe(`P${total - 40}`);
    if (hidden) expect(screen.getByText(`and ${hidden} more`)).toBeInTheDocument();
    else expect(screen.queryByText(/more$/)).not.toBeInTheDocument();
  });

  it('shows markup in names and the title as text', async () => {
    const { socket } = await openDisplayScreen();
    socket.accept(displayLobby({ title: '<i>Party</i>' }));
    socket.send('participants', people('<b>Ada</b>'));

    expect(h1()).toHaveTextContent('<i>Party</i>');
    expect(listed()).toEqual(['<b>Ada</b>']);
    expect(document.querySelector('main b, main i')).toBeNull();
  });
});

function Probe({ config, image, phase, results }: BigScreenProps) {
  return <p data-testid="probe">{JSON.stringify({ config, image, phase, results })}</p>;
}

const secretType = defineSlideType({
  type: 'fixture',
  configVersion: 1,
  draftConfig: z.object({ question: z.string().default(''), correct: z.string().default('') }),
  config: z.object({ question: z.string(), correct: z.string() }),
  defaultConfig: () => ({ question: '', correct: '' }),
  response: null,
  live: {
    acceptsResponses: false,
    allowAnswerChange: false,
    audienceConfig: ({ question }) => ({ question }),
    displayConfig: ({ question }, phase) => ({ question, seenIn: phase }),
  },
});

const fixtureViews = createSlideLiveViewRegistry(
  [
    contentLiveViews,
    defineSlideLiveViews({
      type: 'fixture',
      BigScreen: Probe,
      Audience: () => null,
      Presenter: () => null,
    }),
  ],
  [{ type: 'content' }, { type: 'fixture' }],
);
const fixtureDefinitions = createSlideRegistry([content, secretType]);

const screenRoutes = (definitions: SlideRegistry) => [
  {
    element: <BigScreenShell />,
    children: [
      {
        path: '/w/:workspaceId/s/:sessionId/screen',
        element: <ScreenPage views={fixtureViews} definitions={definitions} />,
      },
      {
        path: '/display/:token',
        element: <DisplayPage views={fixtureViews} definitions={definitions} />,
      },
    ],
  },
  ...createRoutes([]),
];
const fixtureRoutes = screenRoutes(fixtureDefinitions);

const probed = () => JSON.parse(screen.getByTestId('probe').textContent) as unknown;

function fixtureSlide(seq = 2, extra: Record<string, unknown> = {}) {
  return hostSlide({
    seq,
    phase: 'open',
    notes: 'Secret notes',
    nextTitle: 'Secret next',
    extra: {
      slide: {
        id: SLIDE_ONE,
        type: 'fixture',
        config: { question: 'Why?', correct: 'Because' },
        image: null,
        notes: 'Secret notes',
      },
      ...extra,
    },
  });
}

async function openFixtureScreen() {
  installFetch({ 'GET /api/me': signedInPerson(ada) });
  renderApp(HOST_PATH, fixtureRoutes);
  return connected();
}

describe('slides and results', () => {
  it('replaces the lobby with the slide view in the same update', async () => {
    const { socket } = await openDisplayScreen();
    socket.accept(displayLobby());

    socket.send('state', displaySlide({ config: { title: 'Welcome', body: 'Hello' } }));

    expect(screen.getByRole('heading', { level: 2, name: 'Welcome' })).toBeInTheDocument();
    expect(screen.getByText('Hello')).toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    expect(h1()).toHaveTextContent('Team kick-off');
    expect(h1()).toHaveClass('visually-hidden');
    onlyOneH1();
  });

  it('gives the host view the reduced config only, and never notes or counts', async () => {
    const socket = await openFixtureScreen();

    socket.accept(fixtureSlide());
    socket.send('counts', { participants: 7, responses: 5 });

    expect(probed()).toEqual({
      config: { question: 'Why?', seenIn: 'open' },
      image: null,
      phase: 'open',
      results: null,
    });
    expect(document.body.textContent).not.toMatch(/Because|Secret|Answers|Participants/);
  });

  it('updates with results of the current slide only', async () => {
    const socket = await openFixtureScreen();
    socket.accept(fixtureSlide());

    socket.send('results', { slideId: SLIDE_ONE, results: { yes: 2 } });
    expect(probed()).toMatchObject({ results: { yes: 2 } });

    socket.send('results', { slideId: SLIDE_TWO, results: { yes: 9 } });
    expect(probed()).toMatchObject({ results: { yes: 2 } });
  });

  it('passes a display config on as it is', async () => {
    installFetch({ [EXCHANGE]: exchanged });
    renderApp(DISPLAY_PATH, fixtureRoutes);
    const socket = await connected();
    const config = { question: 'Why?', seenIn: 'server' };

    socket.accept(
      displaySlide({
        phase: 'open',
        extra: { slide: { id: SLIDE_ONE, type: 'fixture', config, image: null } },
      }),
    );

    expect(probed()).toMatchObject({ config });
  });

  it.each([
    ['slide', false, () => undefined],
    ['blank screen', true, () => latestSocket().accept(displaySlide({ extra: { blank: true } }))],
  ])('is out of date for an unknown type, also on a %s', async (_name, blank, before) => {
    const { socket } = await openDisplayScreen();
    before();

    socket.send(
      'state',
      displaySlide({
        seq: 3,
        extra: {
          blank,
          status: 'live',
          slide: { id: SLIDE_ONE, type: 'nope', config: {}, image: null },
        },
      }),
    );

    expect(screen.getByRole('alert')).toHaveTextContent(
      'This page is out of date. Reload it to continue.',
    );
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expect(screen.queryByText('482 913')).not.toBeInTheDocument();
    onlyOneH1();
  });

  it('is out of date for a state it cannot read', async () => {
    const { socket } = await openDisplayScreen();
    socket.accept(displayLobby());

    socket.send('state', { addedByANewerServer: true });

    expect(h1()).toHaveTextContent('This page is out of date. Reload it to continue.');
    expect(screen.queryByText('482 913')).not.toBeInTheDocument();
  });

  it('is out of date on the host page for a type it has no definition of', async () => {
    installFetch({ 'GET /api/me': signedInPerson(ada) });
    renderApp(HOST_PATH, screenRoutes(createSlideRegistry([content])));
    const socket = await connected();

    socket.accept(fixtureSlide());

    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expect(screen.queryByTestId('probe')).not.toBeInTheDocument();
  });
});

describe('countdown', () => {
  it.each([
    ['open', SERVER_NOW + 20_000, '0:20', false],
    ['open', SERVER_NOW - 1000, '0:00', true],
    ['open', null, null, false],
    ['closed', SERVER_NOW + 20_000, null, false],
  ] as const)('in phase %s with deadline %s', async (phase, deadline, time, timeUp) => {
    const { socket } = await openDisplayScreen();

    socket.accept(displaySlide({ phase, extra: { deadline, bannerVisible: false } }));

    if (time) expect(screen.getByText(time)).toBeInTheDocument();
    else expect(screen.queryByText('Time left')).not.toBeInTheDocument();
    expect(screen.queryAllByText('Time is up')).toHaveLength(timeUp ? 1 : 0);
    for (const region of screen.getAllByRole('status')) expect(region).toBeEmptyDOMElement();
  });
});

describe('blank', () => {
  it('shows only the hidden heading and the full-screen button, then the current slide', async () => {
    stubFullScreen();
    const { socket } = await openDisplayScreen();
    socket.accept(displaySlide());
    socket.send('participants', people('Ada'));

    socket.send('state', displaySlide({ seq: 3, phase: 'open', extra: { blank: true } }));

    expect(h1()).toHaveTextContent('The host has blanked the screen');
    expect(h1()).toHaveClass('visually-hidden');
    expect(screen.getByRole('main').textContent).toBe('The host has blanked the screenFull screen');
    expect(screen.getByRole('button', { name: 'Full screen' })).toBeVisible();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(document.title).toBe('Team kick-off - Big screen - Synapse');

    socket.send(
      'state',
      displaySlide({ seq: 4, slideId: SLIDE_TWO, config: { title: 'Second', body: '' } }),
    );

    expect(screen.getByRole('heading', { level: 2, name: 'Second' })).toBeInTheDocument();
    expect(screen.queryByText('The host has blanked the screen')).not.toBeInTheDocument();
  });

  it('hides a running countdown', async () => {
    const { socket } = await openDisplayScreen();

    socket.accept(
      displaySlide({ phase: 'open', extra: { blank: true, deadline: SERVER_NOW + 20_000 } }),
    );

    expect(screen.queryByText('Time left')).not.toBeInTheDocument();
    expect(screen.queryByText('0:20')).not.toBeInTheDocument();
  });

  it('stays black without "Reconnecting..." while the connection drops and returns', async () => {
    const { socket } = await openDisplayScreen();
    socket.accept(displaySlide({ extra: { blank: true } }));
    vi.useFakeTimers();
    try {
      socket.drop();
      expect(h1()).toHaveTextContent('The host has blanked the screen');
      expect(screen.queryByText(RECONNECTING)).not.toBeInTheDocument();
      act(() => vi.advanceTimersByTime(1000));
    } finally {
      vi.useRealTimers();
    }

    latestSocket().accept(displaySlide({ seq: 3, extra: { blank: true } }));

    expect(h1()).toHaveTextContent('The host has blanked the screen');
    expect(screen.queryByText('Agenda')).not.toBeInTheDocument();
  });
});

const imageOf = (decorative: boolean) => ({
  url: `/api/live/sessions/${SESSION_ID}/images/${IMAGE_ID}`,
  width: 800,
  height: 600,
  alt: decorative ? '' : 'Front door',
  decorative,
});

describe('images', () => {
  const image = () => document.querySelector('img');

  it('loads the given URL', async () => {
    const { socket } = await openDisplayScreen();

    socket.accept(displaySlide({ image: imageOf(false) }));

    expect(screen.getByRole('img', { name: 'Front door' })).toHaveAttribute(
      'src',
      imageOf(false).url,
    );
  });

  it('shows the alt text of a failed image and asks again when the connection returns', async () => {
    const { socket } = await openDisplayScreen();
    socket.accept(displaySlide({ image: imageOf(false) }));
    fireEvent.error(image()!);

    expect(image()).toBeNull();
    expect(screen.getByText('Front door')).toBeInTheDocument();
    expect(screen.getByText('Agenda')).toBeInTheDocument();
    expect(screen.getByText('Hello')).toBeInTheDocument();

    vi.useFakeTimers();
    try {
      socket.drop();
      expect(image()).toBeNull();
      act(() => vi.advanceTimersByTime(1000));
    } finally {
      vi.useRealTimers();
    }
    latestSocket().accept(displaySlide({ seq: 3, image: imageOf(false) }));

    expect(image()).not.toBeNull();
  });

  it('leaves a loaded image in place when the connection returns', async () => {
    const { socket } = await openDisplayScreen();
    socket.accept(displaySlide({ image: imageOf(false) }));
    const loaded = image();
    vi.useFakeTimers();
    try {
      socket.drop();
      act(() => vi.advanceTimersByTime(1000));
    } finally {
      vi.useRealTimers();
    }

    latestSocket().accept(displaySlide({ seq: 3, image: imageOf(false) }));

    expect(image()).toBe(loaded);
  });

  it('shows nothing for a failed decorative image and asks again when shown again', async () => {
    const { socket } = await openDisplayScreen();
    socket.accept(displaySlide({ image: imageOf(true) }));
    fireEvent.error(image()!);

    expect(image()).toBeNull();
    expect(screen.getByRole('main').querySelector('.live-slide__image')).toBeNull();
    expect(screen.getByText('Agenda')).toBeInTheDocument();

    socket.send('state', displaySlide({ seq: 3, slideId: SLIDE_TWO }));
    socket.send('state', displaySlide({ seq: 4, image: imageOf(true) }));

    expect(image()).not.toBeNull();
  });
});

function stubFullScreen(refuse = false) {
  let element: Element | null = null;
  const change = (next: Element | null) => {
    element = next;
    document.dispatchEvent(new Event('fullscreenchange'));
  };
  const request = vi.fn(async () => {
    if (refuse) throw new TypeError('refused');
    change(document.documentElement);
  });
  const exit = vi.fn(async () => change(null));
  Object.defineProperties(document, {
    fullscreenEnabled: { configurable: true, get: () => true },
    fullscreenElement: { configurable: true, get: () => element },
    exitFullscreen: { configurable: true, value: exit },
  });
  Object.defineProperty(document.documentElement, 'requestFullscreen', {
    configurable: true,
    value: request,
  });
  return {
    request,
    exit,
    accept: () => {
      refuse = false;
    },
    /** The browser's own way out, as Escape does. */
    escape: () => act(() => change(null)),
  };
}

describe('full screen', () => {
  const button = () => screen.getByRole('button', { name: /full screen/i });

  it('has no button where full screen is not supported, but keeps its space', async () => {
    const { socket } = await openDisplayScreen();
    socket.accept(displayLobby());

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByRole('main').querySelector('.bigscreen__controls')).not.toBeNull();
  });

  it('shows no refusal when leaving full screen is rejected', async () => {
    const stub = stubFullScreen();
    stub.exit.mockRejectedValueOnce(new TypeError('rejected'));
    const user = userEvent.setup();
    const { socket } = await openDisplayScreen();
    socket.accept(displayLobby());
    await user.click(button());

    await user.click(button());

    expect(stub.exit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(button()).toHaveTextContent('Exit full screen');
  });

  it('enters and leaves by keyboard and keeps full screen across changes', async () => {
    const stub = stubFullScreen();
    const user = userEvent.setup();
    const { socket } = await openDisplayScreen();
    socket.accept(displayLobby());

    button().focus();
    await user.keyboard('{Enter}');
    expect(button()).toHaveTextContent('Exit full screen');

    socket.send('state', displaySlide({ seq: 2 }));
    socket.send('state', displaySlide({ seq: 3, extra: { blank: true } }));
    socket.drop();
    expect(button()).toHaveTextContent('Exit full screen');

    await user.click(button());
    expect(stub.exit).toHaveBeenCalledTimes(1);
    expect(button()).toHaveTextContent(/^Full screen$/);

    await user.click(button());
    stub.escape();
    expect(button()).toHaveTextContent(/^Full screen$/);
  });

  it('is offered on a final screen too', async () => {
    stubFullScreen();
    const { socket } = await openDisplayScreen();

    socket.refuse('session_ended');

    expect(button()).toBeVisible();
  });

  it('hides the button and pointer after 3 seconds without movement or keys', async () => {
    const stub = stubFullScreen();
    const { socket } = await openDisplayScreen();
    socket.accept(displaySlide({ extra: { blank: true } }));
    vi.useFakeTimers();
    await act(async () => button().click());
    const main = screen.getByRole('main');

    act(() => vi.advanceTimersByTime(2999));
    expect(screen.getByRole('button')).toBeVisible();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(main).toHaveClass('bigscreen--idle');

    fireEvent.keyDown(window, { key: 'a' });
    expect(screen.getByRole('button')).toBeVisible();
    expect(main).not.toHaveClass('bigscreen--idle');

    act(() => vi.advanceTimersByTime(2000));
    fireEvent.pointerMove(window);
    act(() => vi.advanceTimersByTime(2000));
    expect(screen.getByRole('button')).toBeVisible();
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.queryByRole('button')).not.toBeInTheDocument();

    stub.escape();
    act(() => vi.advanceTimersByTime(10_000));
    expect(screen.getByRole('button', { name: 'Full screen' })).toBeVisible();
    expect(main).not.toHaveClass('bigscreen--idle');
  });

  it('shows the refusal until the next attempt', async () => {
    const stub = stubFullScreen(true);
    const user = userEvent.setup();
    const { socket } = await openDisplayScreen();
    socket.accept(displayLobby());

    await user.click(button());
    expect(screen.getByRole('alert')).toHaveTextContent(REFUSAL);
    expect(button()).toHaveTextContent(/^Full screen$/);

    stub.accept();
    await user.click(button());

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(button()).toHaveTextContent('Exit full screen');
  });
});

describe('connection and accessibility', () => {
  it('shows connecting, then keeps the last screen while reconnecting', async () => {
    const { socket } = await openDisplayScreen();
    expect(document.title).toBe('Connecting to the session... - Synapse');
    onlyOneH1();
    socket.accept(displaySlide());
    vi.useFakeTimers();
    try {
      socket.drop();
      expect(screen.getByText(RECONNECTING)).toHaveAttribute('role', 'status');
      expect(screen.getByText('Agenda')).toBeInTheDocument();
      act(() => vi.advanceTimersByTime(1000));
    } finally {
      vi.useRealTimers();
    }

    latestSocket().accept(displaySlide({ seq: 3, config: { title: 'Now', body: '' } }));

    expect(screen.getByText('Now')).toBeInTheDocument();
    expect(screen.queryByText(RECONNECTING)).not.toBeInTheDocument();
  });

  it('announces nothing when the slide or phase changes', async () => {
    const { socket } = await openDisplayScreen();
    socket.accept(displayLobby());

    socket.send('state', displaySlide({ phase: 'open' }));

    for (const region of screen.getAllByRole('status')) expect(region).toBeEmptyDOMElement();
    expect(within(screen.getByRole('main')).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('has no axe violations in the lobby, on a slide and blanked', async () => {
    stubFullScreen();
    const { socket } = await openDisplayScreen();
    const violations = async () => {
      const result = await axe.run(document.documentElement, {
        rules: { 'color-contrast': { enabled: false } },
      });
      return result.violations.map((violation) => violation.id);
    };
    document.documentElement.lang = 'en';

    socket.accept(displayLobby());
    socket.send('participants', people('Ada'));
    expect(await violations()).toEqual([]);
    socket.send('state', displaySlide({ image: imageOf(false) }));
    expect(await violations()).toEqual([]);
    socket.send('state', displaySlide({ seq: 3, extra: { blank: true } }));
    expect(await violations()).toEqual([]);
  });
});
