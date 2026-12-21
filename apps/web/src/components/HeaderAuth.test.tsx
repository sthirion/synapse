import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, type Mock } from 'vitest';
import {
  apiErrorResponse,
  installFetch,
  ok,
  requestsTo,
  signedInAs,
  signedOut,
  type Handler,
} from '../test/fetchMock';
import { renderApp } from '../test/renderApp';

const SIGN_OUT = 'POST /api/auth/sign-out';

let fetchMock: Mock<typeof fetch>;

function header() {
  return within(screen.getByRole('banner'));
}

async function openMenu(displayName = 'Ada') {
  const user = userEvent.setup();
  const rendered = renderApp('/join');
  await user.click(await header().findByRole('button', { name: displayName }));
  return { user, ...rendered };
}

/** Signed in until the sign-out succeeds, like the real session cookie. */
function installSession(signOutHandler: Handler, displayName = 'Ada') {
  let signedIn = true;
  fetchMock = installFetch({
    'GET /api/me': (init) => (signedIn ? signedInAs(displayName)(init) : signedOut(init)),
    [SIGN_OUT]: async (init) => {
      const response = await signOutHandler(init);
      if (response.ok) signedIn = false;
      return response;
    },
  });
}

beforeEach(() => {
  installSession(ok);
});

describe('header, signed out', () => {
  it('shows a Sign in link after the theme toggle', async () => {
    installFetch({ 'GET /api/me': signedOut });
    renderApp('/join');

    const link = await header().findByRole('link', { name: 'Sign in' });

    expect(link).toHaveAttribute('href', '/signin');
    expect(
      screen.getByRole('button', { name: 'Theme: System' }).compareDocumentPosition(link) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('shows no Sign in link on /signin', async () => {
    installFetch({ 'GET /api/me': signedOut });
    renderApp('/signin');

    await screen.findByLabelText('Email');

    expect(header().queryByRole('link', { name: 'Sign in' })).not.toBeInTheDocument();
  });

  it('shows neither the link nor the menu while the session is loading', () => {
    installFetch({ 'GET /api/me': () => new Promise<Response>(() => undefined) });
    renderApp('/join');

    expect(header().queryByRole('link', { name: 'Sign in' })).not.toBeInTheDocument();
    expect(header().queryByRole('button', { name: 'Ada' })).not.toBeInTheDocument();
  });

  it('shows the Sign in link when the session check fails', async () => {
    installFetch({ 'GET /api/me': () => apiErrorResponse(500, 'internal_error') });
    renderApp('/join');

    expect(await header().findByRole('link', { name: 'Sign in' })).toBeInTheDocument();
  });
});

describe('header, signed in', () => {
  it('shows the display name button, collapsed, instead of the Sign in link', async () => {
    renderApp('/join');

    const button = await header().findByRole('button', { name: 'Ada' });

    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(header().queryByRole('link', { name: 'Sign in' })).not.toBeInTheDocument();
    expect(header().queryByRole('link', { name: 'Account' })).not.toBeInTheDocument();
  });

  it('opens the panel with Account and Sign out on click', async () => {
    await openMenu();

    expect(header().getByRole('button', { name: 'Ada' })).toHaveAttribute('aria-expanded', 'true');
    expect(header().getByRole('link', { name: 'Account' })).toHaveAttribute('href', '/account');
    expect(header().getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
  });

  it.each(['{Enter}', ' '])('opens the panel from the keyboard with %j', async (key) => {
    const user = userEvent.setup();
    renderApp('/join');
    const button = await header().findByRole('button', { name: 'Ada' });
    button.focus();

    await user.keyboard(key);

    expect(button).toHaveAttribute('aria-expanded', 'true');
  });

  it('closes on Escape and returns focus to the button', async () => {
    const { user } = await openMenu();
    header().getByRole('link', { name: 'Account' }).focus();

    await user.keyboard('{Escape}');

    const button = header().getByRole('button', { name: 'Ada' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveFocus();
    expect(header().queryByRole('link', { name: 'Account' })).not.toBeInTheDocument();
  });

  it('stays open for a key other than Escape', async () => {
    const { user } = await openMenu();

    await user.keyboard('a');

    expect(header().getByRole('button', { name: 'Ada' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('closes on a click outside', async () => {
    const { user } = await openMenu();

    await user.click(screen.getByRole('main'));

    expect(header().getByRole('button', { name: 'Ada' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('closes when the button is activated again', async () => {
    const { user } = await openMenu();

    await user.click(header().getByRole('button', { name: 'Ada' }));

    expect(header().getByRole('button', { name: 'Ada' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('keeps the full display name as the accessible name of a 50 character name', async () => {
    const name = 'N'.repeat(50);
    installSession(ok, name);
    renderApp('/join');

    expect(await header().findByRole('button', { name })).toHaveTextContent(name);
  });

  it('falls back to "Account" for an empty display name', async () => {
    installSession(ok, '');
    renderApp('/join');

    expect(await header().findByRole('button', { name: 'Account' })).toBeInTheDocument();
  });

  it('closes the panel when the Account link is followed', async () => {
    const { user, router } = await openMenu();

    await user.click(header().getByRole('link', { name: 'Account' }));

    expect(router.state.location.pathname).toBe('/account');
    expect(header().getByRole('button', { name: 'Ada' })).toHaveAttribute('aria-expanded', 'false');
  });
});

describe('sign out', () => {
  it('posts an empty object, goes home and shows the Sign in link', async () => {
    const { user, router } = await openMenu();

    await user.click(header().getByRole('button', { name: 'Sign out' }));

    expect(await header().findByRole('link', { name: 'Sign in' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');
    const [, init] = fetchMock.mock.calls.find(([, call]) => call?.method === 'POST') ?? [];
    expect(init?.body).toBe('{}');
    expect(header().queryByRole('button', { name: 'Ada' })).not.toBeInTheDocument();
  });

  it('clears cached data so the next session starts clean', async () => {
    const { user, queryClient } = await openMenu();
    queryClient.setQueryData(['other'], 'private');

    await user.click(header().getByRole('button', { name: 'Sign out' }));

    await header().findByRole('link', { name: 'Sign in' });
    expect(queryClient.getQueryData(['other'])).toBeUndefined();
  });

  it.each([
    ['a 500', () => apiErrorResponse(500, 'internal_error')],
    [
      'a network failure',
      () => {
        throw new TypeError('network');
      },
    ],
  ])('keeps the presenter signed in after %s and says so', async (_label, handler) => {
    installSession(handler);
    const { user, queryClient } = await openMenu();
    queryClient.setQueryData(['other'], 'kept');

    await user.click(header().getByRole('button', { name: 'Sign out' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not sign you out. Try again.',
    );
    expect(header().getByRole('button', { name: 'Ada' })).toBeInTheDocument();
    expect(queryClient.getQueryData(['other'])).toBe('kept');
  });

  it('signs out on a retry after a failure and removes the error message', async () => {
    let attempts = 0;
    installSession((init) =>
      attempts++ === 0 ? apiErrorResponse(500, 'internal_error') : ok(init),
    );
    const { user, router } = await openMenu();
    await user.click(header().getByRole('button', { name: 'Sign out' }));
    await screen.findByRole('alert');

    await user.click(header().getByRole('button', { name: 'Sign out' }));

    expect(await header().findByRole('link', { name: 'Sign in' })).toBeInTheDocument();
    expect(requestsTo(fetchMock, SIGN_OUT)).toBe(2);
    expect(router.state.location.pathname).toBe('/');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('sends one request for a double click', async () => {
    let release: (response: Response) => void = () => undefined;
    installSession(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    const { user } = await openMenu();
    const signOutButton = header().getByRole('button', { name: 'Sign out' });

    await user.dblClick(signOutButton);

    expect(requestsTo(fetchMock, SIGN_OUT)).toBe(1);
    release(new Response('{}', { status: 200 }));
    await waitFor(() => expect(header().queryByRole('button', { name: 'Ada' })).toBeNull());
  });
});
