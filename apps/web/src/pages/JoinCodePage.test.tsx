import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { fakeIo, sockets } from '../test/fakeSocket';
import {
  apiErrorResponse,
  bodiesSentTo,
  installFetch,
  jsonResponse,
  pending,
  requestsBesidesSession,
  signedOut,
  type Handler,
} from '../test/fetchMock';
import { PARTICIPANT_ID, SESSION_ID } from '../test/liveFixtures';
import { renderApp } from '../test/renderApp';

vi.mock('socket.io-client', () => ({
  io: (url: string, options: unknown) => fakeIo(url, options),
}));

const LOOKUP = 'GET /api/live/codes/482913';
const JOIN = 'POST /api/live/join';
const MARKER = `synapse.join.${SESSION_ID}`;
const TITLE = 'Team kick-off';
const NOT_FOUND = 'No session with this code';
const LOCKED = 'The host has locked joining. Ask the host to unlock it, then try again.';

const found =
  (extra: Record<string, unknown> = { joinable: true }): Handler =>
  () =>
    jsonResponse(200, { sessionId: SESSION_ID, title: TITLE, ...extra });

const joined =
  (status: number): Handler =>
  () =>
    jsonResponse(status, {
      sessionId: SESSION_ID,
      participant: { id: PARTICIPANT_ID, nickname: 'Ada' },
    });

function api(lookup: Handler = found(), join: Handler = joined(201)) {
  return installFetch({ 'GET /api/me': signedOut, [LOOKUP]: lookup, [JOIN]: join });
}

const lookups = (fetchMock: Mock<typeof fetch>) => bodiesSentTo(fetchMock, LOOKUP).length;
const heading = () => screen.getByRole('heading', { level: 1 });
const field = () => screen.getByRole('textbox', { name: 'Nickname' });

async function submit(nickname: string) {
  const user = userEvent.setup();
  await screen.findByRole('textbox', { name: 'Nickname' });
  if (nickname) {
    await user.click(field());
    await user.paste(nickname);
  }
  await user.click(screen.getByRole('button', { name: 'Join' }));
  return user;
}

async function violations() {
  const result = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } });
  return result.violations;
}

beforeEach(() => {
  sockets.length = 0;
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe('JoinCodePage lookup', () => {
  it('looks the code up once and shows the title and the form', async () => {
    const fetchMock = api();

    renderApp('/j/482913');

    expect(await screen.findByRole('heading', { level: 1, name: TITLE })).toBeInTheDocument();
    expect(field()).toHaveAccessibleDescription('Up to 24 characters');
    expect(screen.getByRole('button', { name: 'Join' })).toBeInTheDocument();
    expect(document.title).toBe(`${TITLE} - Synapse`);
    expect(lookups(fetchMock)).toBe(1);
    expect(await violations()).toEqual([]);
  });

  it('cleans white space from the code in the URL', async () => {
    const fetchMock = api();

    renderApp('/j/482%20913');

    await screen.findByRole('textbox', { name: 'Nickname' });
    expect(lookups(fetchMock)).toBe(1);
  });

  it('says that it is looking up', () => {
    api(pending);

    renderApp('/j/482913');

    expect(screen.getByText('Looking up the session...')).toBeInTheDocument();
    expect(heading()).toBeInTheDocument();
  });

  it.each(['12345', '1234567', '12a456', '482-913'])(
    'treats %s as unknown without a request',
    async (code) => {
      const fetchMock = api();

      renderApp(`/j/${code}`);

      expect(heading()).toHaveTextContent(NOT_FOUND);
      expect(requestsBesidesSession(fetchMock)).toEqual([]);
      expect(await violations()).toEqual([]);
    },
  );

  it('shows an unknown code with a link to enter another', async () => {
    const fetchMock = api(() => apiErrorResponse(404, 'session_not_found'));

    renderApp('/j/482913');

    expect(await screen.findByRole('heading', { name: NOT_FOUND })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Enter another code' })).toHaveAttribute(
      'href',
      '/join',
    );
    expect(lookups(fetchMock)).toBe(1);
  });

  it.each([
    ['locked', LOCKED],
    ['full', 'This session is full.'],
  ])('shows a %s session with "Try again" and no form', async (reason, message) => {
    const fetchMock = api(found({ joinable: false, reason }));
    renderApp('/j/482913');

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(heading()).toHaveTextContent(TITLE);
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(await violations()).toEqual([]);

    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(lookups(fetchMock)).toBe(2));
  });

  it.each([
    [
      '429',
      () => apiErrorResponse(429, 'rate_limited'),
      'Too many attempts. Wait a minute and try again.',
    ],
    ['500', () => apiErrorResponse(500, 'internal_error'), 'We could not look up this session.'],
    ['503', () => new Response('', { status: 503 }), 'We could not look up this session.'],
    [
      'network failure',
      () => Promise.reject(new TypeError('offline')),
      'We could not look up this session.',
    ],
    ['bad body', () => jsonResponse(200, {}), 'We could not look up this session.'],
  ])('after %s it waits for "Try again", which sends one lookup', async (_name, fail, message) => {
    const fetchMock = api(fail);
    renderApp('/j/482913');
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(await violations()).toEqual([]);

    act(() => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('online'));
    });
    expect(lookups(fetchMock)).toBe(1);

    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(lookups(fetchMock)).toBe(2));
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(lookups(fetchMock)).toBe(2);
  });
});

describe('JoinCodePage join', () => {
  it.each([201, 200])(
    'sends the code and nickname and on %i replaces the entry with the live page',
    async (status) => {
      const fetchMock = api(found(), joined(status));
      const { router } = renderApp('/j/482913');

      await submit('  Ada  ');

      await waitFor(() => expect(router.state.location.pathname).toBe(`/live/${SESSION_ID}`));
      expect(router.state.historyAction).toBe('REPLACE');
      expect(bodiesSentTo(fetchMock, JOIN)).toEqual([{ code: '482913', nickname: 'Ada' }]);
      expect({ ...window.localStorage }).toEqual({ [MARKER]: '482913' });
    },
  );

  it('submits with Enter and ignores a second submit while joining', async () => {
    const fetchMock = api(found(), pending);
    renderApp('/j/482913');
    const user = userEvent.setup();
    await screen.findByRole('textbox', { name: 'Nickname' });

    await user.type(field(), 'Ada{Enter}');
    await user.click(screen.getByRole('button', { name: 'Joining...' }));

    expect(bodiesSentTo(fetchMock, JOIN)).toHaveLength(1);
  });

  it.each([
    ['', 'Enter a nickname.'],
    ['   ', 'Enter a nickname.'],
    ['\u200B\u2800\u3164', 'Enter a nickname.'],
    ['a'.repeat(25), 'Nickname must be at most 24 characters.'],
    [`${'a'.repeat(24)}\u0007b`, 'Nickname must be at most 24 characters.'],
    ['Ad\u0007a', 'Nickname cannot contain control characters.'],
    ['Ad\u0000a', 'Nickname cannot contain control characters.'],
  ])('refuses %j before sending', async (nickname, message) => {
    const fetchMock = api();
    renderApp('/j/482913');

    await submit(nickname);

    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(field()).toHaveFocus();
    expect(field()).toHaveAttribute('aria-invalid', 'true');
    expect(bodiesSentTo(fetchMock, JOIN)).toEqual([]);
  });

  it('accepts 24 emoji', async () => {
    const fetchMock = api();
    renderApp('/j/482913');

    await submit('😀'.repeat(24));

    await waitFor(() => expect(bodiesSentTo(fetchMock, JOIN)).toHaveLength(1));
  });

  it.each([
    [
      409,
      'nickname_taken',
      'Someone in this session already uses this nickname. Choose another.',
      true,
    ],
    [409, 'joining_locked', LOCKED, false],
    [409, 'session_full', 'This session is full.', false],
    [400, 'validation_failed', 'Check your nickname.', true],
    [429, 'rate_limited', 'Too many attempts. Wait a minute and try again.', false],
    [500, 'internal_error', 'Something went wrong. Try again.', false],
  ])('after %i %s keeps the form and what was typed', async (status, code, message, onField) => {
    api(found(), () => apiErrorResponse(status, code));
    renderApp('/j/482913');

    await submit('Ada');

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(field()).toHaveValue('Ada');
    expect(field().getAttribute('aria-invalid')).toBe(onField ? 'true' : null);
    expect(await violations()).toEqual([]);
  });

  it('shows the generic alert on a network failure', async () => {
    api(found(), () => Promise.reject(new TypeError('offline')));
    renderApp('/j/482913');

    await submit('Ada');

    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong. Try again.');
    expect(field()).toHaveValue('Ada');
  });

  it('replaces the form when removed', async () => {
    api(found(), () => apiErrorResponse(403, 'participant_removed'));
    renderApp('/j/482913');

    await submit('Ada');

    const removed = await screen.findByRole('heading', {
      level: 1,
      name: 'You were removed from this session',
    });
    expect(removed).toHaveFocus();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('shows the unknown code screen when the session is gone', async () => {
    api(found(), () => apiErrorResponse(404, 'session_not_found'));
    renderApp('/j/482913');

    await submit('Ada');

    expect(await screen.findByRole('heading', { name: NOT_FOUND })).toHaveFocus();
  });
});

describe('JoinCodePage focus on "Try again"', () => {
  function answers(second: Handler) {
    let calls = 0;
    api((init) => {
      calls += 1;
      return calls === 1 ? apiErrorResponse(500, 'internal_error') : second(init);
    });
    renderApp('/j/482913');
  }

  async function retry() {
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Try again' }));
  }

  it('moves to the heading while looking up', async () => {
    answers(pending);

    await retry();

    expect(await screen.findByText('Looking up the session...')).toBeInTheDocument();
    expect(heading()).toHaveFocus();
  });

  it.each([
    ['the form', found(), TITLE],
    ['the unknown code screen', () => apiErrorResponse(404, 'session_not_found'), NOT_FOUND],
  ])('stays on the heading of %s', async (_name, second, name) => {
    answers(second);

    await retry();

    expect(await screen.findByRole('heading', { level: 1, name })).toHaveFocus();
  });

  it('does not take focus on a first visit to an unknown code', async () => {
    api(() => apiErrorResponse(404, 'session_not_found'));

    renderApp('/j/482913');

    expect(await screen.findByRole('heading', { name: NOT_FOUND })).not.toHaveFocus();
  });
});

describe('JoinCodePage returning', () => {
  it.each([
    ['joinable', { joinable: true }],
    ['locked', { joinable: false, reason: 'locked' }],
    ['full', { joinable: false, reason: 'full' }],
  ])('goes straight to the live page with a marker (%s)', async (_name, extra) => {
    window.localStorage.setItem(MARKER, '482913');
    api(found(extra));

    const { router } = renderApp('/j/482913');

    await waitFor(() => expect(router.state.location.pathname).toBe(`/live/${SESSION_ID}`));
    expect(router.state.historyAction).toBe('REPLACE');
  });

  it('shows the form and still joins when storage is unavailable', async () => {
    const blocked = () => {
      throw new DOMException('blocked', 'SecurityError');
    };
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(blocked);
    api(found(), joined(200));
    const { router } = renderApp('/j/482913');

    await submit('Ada');

    await waitFor(() => expect(router.state.location.pathname).toBe(`/live/${SESSION_ID}`));
  });

  it.each([
    ['the form', { joinable: true }],
    ['the locked message', { joinable: false, reason: 'locked' }],
  ])('shows the rejoin notice above %s', async (_name, extra) => {
    api(found(extra));

    renderApp({ pathname: '/j/482913', state: { rejoin: true } });

    const notice = await screen.findByText(
      'Join again with another nickname. Your earlier one stays reserved.',
    );
    const below = screen.queryByRole('textbox') ?? screen.getByText(LOCKED);
    expect(notice.compareDocumentPosition(below)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('follows a lost seat back to the form, once', async () => {
    window.localStorage.setItem(MARKER, '482913');
    api();
    const { router } = renderApp(`/live/${SESSION_ID}`);

    sockets[0]!.refuse('unauthorized');

    expect(await screen.findByRole('textbox', { name: 'Nickname' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/j/482913');
    expect(sockets).toHaveLength(1);
  });
});
