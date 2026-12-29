import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { QUERY_KEYS } from '../constants/queryKeys';
import {
  apiErrorResponse,
  bodiesSentTo,
  installFetch,
  jsonResponse,
  meResponseBody,
  ok,
  requestsBesidesSession,
  requestsTo,
  signedInAs,
  signedOut,
  type Handler,
} from '../test/fetchMock';
import { renderApp } from '../test/renderApp';

const RESET = 'POST /api/auth/reset-password';
const TOKEN = 'tok3n-AbC_123';
const PASSWORD = 'correct horse battery';
const INVALID_HEADING = 'Reset link not valid';

let fetchMock: Mock<typeof fetch>;

function install(handler: Handler, me: Handler = signedOut) {
  fetchMock = installFetch({ 'GET /api/me': me, [RESET]: handler });
}

async function openForm(path = `/reset-password?token=${TOKEN}`) {
  const user = userEvent.setup();
  const rendered = renderApp(path);
  await screen.findByLabelText('New password');
  return { user, ...rendered };
}

async function typePassword(user: ReturnType<typeof userEvent.setup>, value: string) {
  await user.click(screen.getByLabelText('New password'));
  await user.paste(value);
}

async function submitPassword(user: ReturnType<typeof userEvent.setup>, value: string) {
  await typePassword(user, value);
  await user.click(screen.getByRole('button', { name: 'Set new password' }));
}

beforeEach(() => {
  install(ok);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ResetPasswordPage form view', () => {
  it('shows one h1, the title and a new-password field with its rule and count', async () => {
    await openForm();

    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1, name: 'Choose a new password' })).toBeVisible();
    expect(document.title).toBe('Choose a new password - Synapse');
    const field = screen.getByLabelText('New password');
    expect(field).toHaveAttribute('name', 'newPassword');
    expect(field).toHaveAttribute('autocomplete', 'new-password');
    expect(field).toHaveAccessibleDescription('Use 15 to 128 characters. 0 characters');
    expect(screen.getByRole('button', { name: 'Set new password' })).toBeVisible();
  });

  it('removes the token from the address bar and the history entry without a request', async () => {
    const { router } = await openForm();

    await waitFor(() => expect(router.state.location.search).toBe(''));
    expect(router.state.location.pathname).toBe('/reset-password');
    expect(router.state.location.state).toBeNull();
    expect(router.state.historyAction).toBe('REPLACE');
    expect(requestsBesidesSession(fetchMock)).toEqual([]);
  });

  it('keeps the token out of the DOM, storage, cookies and the console', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method),
    );
    const { user, router } = await openForm();
    await waitFor(() => expect(router.state.location.search).toBe(''));

    await typePassword(user, PASSWORD);

    expect(document.documentElement.outerHTML).not.toContain(TOKEN);
    expect(setItem).not.toHaveBeenCalled();
    expect(document.cookie).not.toContain(TOKEN);
    for (const spy of consoleSpies) expect(JSON.stringify(spy.mock.calls)).not.toContain(TOKEN);
  });

  it('sends the unchanged password and the token in the body only, never in a URL', async () => {
    const { user } = await openForm();

    await submitPassword(user, ` ${PASSWORD} `);

    await waitFor(() => expect(requestsTo(fetchMock, RESET)).toBe(1));
    expect(bodiesSentTo(fetchMock, RESET)).toEqual([
      { newPassword: ` ${PASSWORD} `, token: TOKEN },
    ]);
    for (const [input] of fetchMock.mock.calls) expect(String(input)).not.toContain(TOKEN);
  });

  it('replaces the whole location, dropping other query parameters too', async () => {
    const { router } = await openForm(`/reset-password?token=${TOKEN}&x=1`);

    await waitFor(() => expect(router.state.location.search).toBe(''));
  });

  it('shows the invalid view after a reload because the token is not recoverable', async () => {
    const first = await openForm();
    await waitFor(() => expect(first.router.state.location.search).toBe(''));
    const reloadedPath = first.router.state.location.pathname;
    first.unmount();

    renderApp(reloadedPath);

    expect(await screen.findByRole('heading', { level: 1, name: INVALID_HEADING })).toBeVisible();
  });
});

describe('ResetPasswordPage invalid link view', () => {
  it.each([
    ['an error redirect', '/reset-password?error=INVALID_TOKEN'],
    ['any other error value', '/reset-password?error=SOMETHING_ELSE'],
    ['an error together with a token', `/reset-password?error=INVALID_TOKEN&token=${TOKEN}`],
    ['no token', '/reset-password'],
    ['an empty token', '/reset-password?token='],
    ['a token of 257 characters', `/reset-password?token=${'a'.repeat(257)}`],
  ])('shows the invalid view for %s and sends nothing', async (_label, path) => {
    renderApp(path);

    expect(await screen.findByRole('heading', { level: 1, name: INVALID_HEADING })).toBeVisible();
    expect(document.title).toBe('Reset link not valid - Synapse');
    expect(
      screen.getByText(
        'This link has expired, was already used or is incomplete. Reset links work once and for 30 minutes.',
      ),
    ).toBeVisible();
    expect(screen.queryByLabelText('New password')).not.toBeInTheDocument();
    expect(requestsBesidesSession(fetchMock)).toEqual([]);
    expect(document.body).not.toHaveTextContent('INVALID_TOKEN');
    expect(document.body).not.toHaveTextContent('SOMETHING_ELSE');
  });

  it('shows the form for a token of exactly 256 characters', async () => {
    renderApp(`/reset-password?token=${'a'.repeat(256)}`);

    expect(await screen.findByLabelText('New password')).toBeVisible();
  });

  it('offers button-styled links to request a new link and to sign in', async () => {
    renderApp('/reset-password');

    const request = await screen.findByRole('link', { name: 'Request a new link' });
    const signIn = screen.getByRole('link', { name: 'Go to sign in' });
    expect(request).toHaveAttribute('href', '/forgot-password');
    expect(request).toHaveClass('button', 'button--secondary');
    expect(signIn).toHaveAttribute('href', '/signin');
    expect(signIn).toHaveClass('button', 'button--secondary');
  });

  it('does not move focus on load', async () => {
    renderApp('/reset-password');

    const heading = await screen.findByRole('heading', { level: 1 });
    expect(heading).not.toHaveFocus();
  });
});

describe('ResetPasswordPage validation', () => {
  it.each([
    ['empty', '', 'Password must be at least 15 characters.'],
    ['14 characters', 'a'.repeat(14), 'Password must be at least 15 characters.'],
    ['129 characters', 'a'.repeat(129), 'Password must be at most 128 characters.'],
  ])('sends nothing for %s and focuses the field', async (_label, value, message) => {
    const { user } = await openForm();

    if (value) await submitPassword(user, value);
    else await user.click(screen.getByRole('button', { name: 'Set new password' }));

    const field = screen.getByLabelText('New password');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveAccessibleDescription(expect.stringContaining(message));
    expect(field).toHaveFocus();
    expect(requestsTo(fetchMock, RESET)).toBe(0);
  });

  it.each([
    ['15 characters', 'a'.repeat(15)],
    ['128 characters', 'a'.repeat(128)],
    ['15 emoji', '😀'.repeat(15)],
    ['15 spaces', ' '.repeat(15)],
  ])('accepts %s', async (_label, value) => {
    const { user } = await openForm();

    await submitPassword(user, value);

    await waitFor(() =>
      expect(bodiesSentTo(fetchMock, RESET)).toEqual([{ newPassword: value, token: TOKEN }]),
    );
  });
});

describe('ResetPasswordPage success', () => {
  it('replaces the location with /signin, passes the state and marks the session signed out', async () => {
    const { user, router, queryClient } = await openForm();

    await submitPassword(user, PASSWORD);

    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));
    expect(router.state.location.search).toBe('');
    expect(router.state.location.state).toEqual({ passwordReset: true });
    expect(router.state.historyAction).toBe('REPLACE');
    expect(queryClient.getQueryData(QUERY_KEYS.me)).toBeNull();
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Your password has been changed. Sign in with your new password.',
    );
    expect(screen.getByLabelText('Password')).toBeVisible();
  });

  it('shows the sign-in form even when an in-flight /api/me answers signed in after the reset', async () => {
    let releaseMe: (response: Response) => void = () => undefined;
    install(
      ok,
      () =>
        new Promise<Response>((resolve) => {
          releaseMe = resolve;
        }),
    );
    const { user, router } = await openForm();
    await submitPassword(user, PASSWORD);
    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));

    releaseMe(jsonResponse(200, meResponseBody('Ada')));

    expect(await screen.findByLabelText('Password')).toBeVisible();
    await waitFor(() => expect(requestsTo(fetchMock, 'GET /api/me')).toBe(1));
    expect(screen.queryByRole('button', { name: 'Ada' })).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/signin');
  });

  it('shows the sign-in form without a display name for a presenter who was signed in', async () => {
    install(ok, signedInAs('Ada'));
    const { user, router } = await openForm();
    expect(await screen.findByRole('button', { name: 'Ada' })).toBeVisible();

    await submitPassword(user, PASSWORD);

    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));
    expect(await screen.findByLabelText('Password')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Ada' })).not.toBeInTheDocument();
  });

  it('signs out another account the browser may still hold', async () => {
    fetchMock = installFetch({
      'GET /api/me': signedInAs('Ada'),
      [RESET]: ok,
      'POST /api/auth/sign-out': ok,
    });
    const { user, router } = await openForm();

    await submitPassword(user, PASSWORD);

    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));
    expect(requestsTo(fetchMock, 'POST /api/auth/sign-out')).toBe(1);
  });
});

describe('ResetPasswordPage refused token', () => {
  it.each([
    ['400 invalid_token', () => apiErrorResponse(400, 'invalid_token')],
    [
      '400 validation_failed naming token',
      () => apiErrorResponse(400, 'validation_failed', [{ path: 'token', message: 'x' }]),
    ],
  ])('switches to the invalid view and focuses its h1 on %s', async (_label, handler) => {
    install(handler);
    const { user } = await openForm();

    await submitPassword(user, PASSWORD);

    const heading = await screen.findByRole('heading', { level: 1, name: INVALID_HEADING });
    expect(heading).toHaveFocus();
    expect(heading).toHaveAttribute('tabindex', '-1');
    expect(screen.queryByLabelText('New password')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Request a new link' })).toBeVisible();
    expect(document.title).toBe('Reset link not valid - Synapse');
  });
});

describe('ResetPasswordPage password_rejected', () => {
  it.each([
    ['too_short', 'Password must be at least 15 characters.'],
    ['too_long', 'Password must be at most 128 characters.'],
    ['common', 'This password is too common or too close to your name or email. Choose another.'],
    ['breached', 'This password appeared in a data breach. Choose another.'],
    ['something_else', 'Choose a different password.'],
  ])(
    'shows the message for reason %s, focuses the field and keeps the value',
    async (reason, message) => {
      install(() =>
        apiErrorResponse(400, 'password_rejected', [{ path: 'newPassword', message: reason }]),
      );
      const { user } = await openForm();

      await submitPassword(user, PASSWORD);

      await waitFor(() =>
        expect(screen.getByLabelText('New password')).toHaveAccessibleDescription(
          expect.stringContaining(message),
        ),
      );
      expect(screen.getByLabelText('New password')).toHaveAttribute('aria-invalid', 'true');
      expect(screen.getByLabelText('New password')).toHaveFocus();
      expect(screen.getByLabelText('New password')).toHaveValue(PASSWORD);
      expect(screen.queryByText('Server text')).not.toBeInTheDocument();
    },
  );

  it('shows the neutral message when the rejection has no details', async () => {
    install(() => apiErrorResponse(400, 'password_rejected'));
    const { user } = await openForm();

    await submitPassword(user, PASSWORD);

    expect(await screen.findByText('Choose a different password.')).toBeVisible();
  });
});

describe('ResetPasswordPage other failures', () => {
  it('shows the rate limit alert for 429 and keeps the form, the password and the token', async () => {
    let attempts = 0;
    install((init) => (attempts++ === 0 ? apiErrorResponse(429, 'rate_limited') : ok(init)));
    const { user, router } = await openForm();

    await submitPassword(user, PASSWORD);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many attempts. Wait a minute and try again.',
    );
    expect(screen.getByLabelText('New password')).toHaveValue(PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Set new password' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));
    expect(bodiesSentTo(fetchMock, RESET)).toEqual([
      { newPassword: PASSWORD, token: TOKEN },
      { newPassword: PASSWORD, token: TOKEN },
    ]);
  });

  it('maps a validation_failed detail on newPassword onto the field', async () => {
    install(() =>
      apiErrorResponse(400, 'validation_failed', [{ path: 'newPassword', message: 'x' }]),
    );
    const { user } = await openForm();

    await submitPassword(user, PASSWORD);

    expect(await screen.findByText('Enter a valid password.')).toBeVisible();
    expect(screen.getByLabelText('New password')).toHaveFocus();
  });

  it('shows a form-level message for validation_failed without known fields', async () => {
    install(() => apiErrorResponse(400, 'validation_failed', []));
    const { user } = await openForm();

    await submitPassword(user, PASSWORD);

    expect(await screen.findByRole('alert')).toHaveTextContent('Check your details and try again.');
  });

  it.each([
    ['a 403 origin_rejected', () => apiErrorResponse(403, 'origin_rejected')],
    ['a 500', () => apiErrorResponse(500, 'internal_error')],
    [
      'a network failure',
      () => {
        throw new TypeError('network');
      },
    ],
  ])('shows the generic alert for %s and keeps the form and password', async (_label, handler) => {
    install(handler);
    const { user } = await openForm();

    await submitPassword(user, PASSWORD);

    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong. Try again.');
    expect(screen.getByLabelText('New password')).toHaveValue(PASSWORD);
    expect(screen.queryByRole('heading', { name: INVALID_HEADING })).not.toBeInTheDocument();
  });

  it('replaces the alert element on a repeated failed submit', async () => {
    install(() => apiErrorResponse(500, 'internal_error'));
    const { user } = await openForm();
    await submitPassword(user, PASSWORD);
    const first = await screen.findByRole('alert');

    await user.click(screen.getByRole('button', { name: 'Set new password' }));

    await waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
  });

  it('sends one request for a double submit, shows the busy label and keeps focus on the button', async () => {
    let release: (response: Response) => void = () => undefined;
    install(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    const { user } = await openForm();
    await typePassword(user, PASSWORD);

    await user.click(screen.getByRole('button', { name: 'Set new password' }));
    const busy = await screen.findByRole('button', { name: 'Saving...' });
    await user.click(busy);
    await user.keyboard('{Enter}');

    expect(requestsTo(fetchMock, RESET)).toBe(1);
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(busy).toHaveAttribute('aria-disabled', 'true');
    expect(busy).not.toBeDisabled();
    expect(busy).toHaveFocus();
    release(jsonResponse(200, {}));
    await screen.findByLabelText('Password');
  });
});

describe('ResetPasswordPage session', () => {
  it('renders the form for a signed-in presenter without redirecting', async () => {
    install(ok, signedInAs('Ada'));
    const { router } = await openForm();

    expect(await screen.findByRole('button', { name: 'Ada' })).toBeVisible();
    expect(router.state.location.pathname).toBe('/reset-password');
  });

  it('renders the invalid view for a signed-in presenter without redirecting', async () => {
    install(ok, signedInAs('Ada'));
    const { router } = renderApp('/reset-password');

    expect(await screen.findByRole('heading', { level: 1, name: INVALID_HEADING })).toBeVisible();
    expect(await screen.findByRole('button', { name: 'Ada' })).toBeVisible();
    expect(router.state.location.pathname).toBe('/reset-password');
  });

  it('renders the form at once while /api/me is loading', () => {
    installFetch({ 'GET /api/me': () => new Promise<Response>(() => undefined) });
    renderApp(`/reset-password?token=${TOKEN}`);

    expect(screen.getByLabelText('New password')).toBeVisible();
  });

  it('renders and works when /api/me fails', async () => {
    install(ok, () => apiErrorResponse(500, 'internal_error'));
    const { user, router } = await openForm();

    await submitPassword(user, PASSWORD);

    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));
  });
});
