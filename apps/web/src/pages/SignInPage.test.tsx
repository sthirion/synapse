import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, type Mock } from 'vitest';
import { QUERY_KEYS } from '../constants/queryKeys';
import {
  apiErrorResponse,
  bodiesSentTo,
  installFetch,
  jsonResponse,
  meResponseBody,
  ok,
  pending,
  requestsBesidesSession,
  requestsTo,
  signedInAs,
  signedOut,
  type Handler,
} from '../test/fetchMock';
import { renderApp } from '../test/renderApp';
import { TOKEN } from '../test/workspaceFixtures';

const SIGN_IN = 'POST /api/auth/sign-in/email';
const RESEND = 'POST /api/auth/send-verification-email';
const VALID_EMAIL = ' Ada@Example.com ';
const VALID_PASSWORD = 'short';

let fetchMock: Mock<typeof fetch>;

/** Signed out until the sign-in succeeds, like the real session cookie. */
function installSignIn(signInHandler: Handler, extra: Record<string, Handler> = {}) {
  let signedIn = false;
  fetchMock = installFetch({
    'GET /api/me': (init) => (signedIn ? signedInAs('Ada')(init) : signedOut(init)),
    [SIGN_IN]: async (init) => {
      const response = await signInHandler(init);
      if (response.ok) signedIn = true;
      return response;
    },
    // `/w` asks for the list; keep it in flight so the location stays on `/w`.
    'GET /api/workspaces': pending,
    ...extra,
  });
}

async function openSignIn(
  path: string | { pathname: string; search?: string; state?: unknown } = '/signin',
) {
  const user = userEvent.setup();
  const rendered = renderApp(path);
  await screen.findByLabelText('Email');
  return { user, ...rendered };
}

async function fillAndSubmit(
  user: ReturnType<typeof userEvent.setup>,
  email: string,
  password: string,
) {
  if (email) await user.type(screen.getByLabelText('Email'), email);
  if (password) await user.type(screen.getByLabelText('Password'), password);
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
}

beforeEach(() => {
  installSignIn(ok);
});

describe('SignInPage form', () => {
  it('shows one h1, the title, labelled fields with autocomplete and a link to sign-up', async () => {
    await openSignIn();

    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(document.title).toBe('Sign in - Synapse');
    expect(screen.getByLabelText('Email')).toHaveAttribute('autocomplete', 'username');
    expect(screen.getByLabelText('Email')).toHaveAttribute('type', 'email');
    expect(screen.getByLabelText('Password')).toHaveAttribute('autocomplete', 'current-password');
    expect(screen.getByRole('link', { name: 'Create an account' })).toHaveAttribute(
      'href',
      '/signup',
    );
  });

  it('does not show the rule or count of the new-password mode', async () => {
    await openSignIn();

    expect(screen.queryByText('Use 15 to 128 characters.')).not.toBeInTheDocument();
    expect(screen.queryByText(/characters$/)).not.toBeInTheDocument();
  });

  it('hides the header "Sign in" link so the page has one sign-in control', async () => {
    await openSignIn();

    expect(screen.queryByRole('link', { name: 'Sign in' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Sign in' })).toHaveLength(1);
  });

  it('sends the normalized credentials once and lands on the default destination', async () => {
    const { user, router } = await openSignIn();

    await fillAndSubmit(user, VALID_EMAIL, VALID_PASSWORD);

    await waitFor(() => expect(router.state.location.pathname).toBe('/w'));
    expect(bodiesSentTo(fetchMock, SIGN_IN)).toEqual([
      { email: 'ada@example.com', password: VALID_PASSWORD },
    ]);
    expect(await screen.findByRole('button', { name: 'Ada' })).toBeInTheDocument();
    expect(router.state.historyAction).toBe('REPLACE');
  });

  it('refetches the session after a successful sign-in', async () => {
    const { user, router } = await openSignIn();

    await fillAndSubmit(user, VALID_EMAIL, VALID_PASSWORD);

    await waitFor(() => expect(router.state.location.pathname).toBe('/w'));
    expect(requestsTo(fetchMock, 'GET /api/me')).toBe(2);
  });

  it('lands on a safe next path with its query', async () => {
    const { user, router } = await openSignIn('/signin?next=%2Fsome%2Fpath%3Fx%3D1');

    await fillAndSubmit(user, VALID_EMAIL, VALID_PASSWORD);

    await waitFor(() => expect(router.state.location.pathname).toBe('/some/path'));
    expect(router.state.location.search).toBe('?x=1');
  });

  it.each([
    ['another origin', 'https://evil.example/'],
    ['a protocol-relative URL', '//evil.example'],
    ['a backslash', '/\\evil.example'],
    ['a tab after the slash', '/\t/evil.example/stolen'],
    ['a script URL', 'javascript:alert(1)'],
    ['an empty value', ''],
    ['an over-long value', `/${'a'.repeat(2048)}`],
    ['the sign-in page', '/signin'],
  ])('ignores a next value with %s', async (_label, next) => {
    const { user, router } = await openSignIn(`/signin?next=${encodeURIComponent(next)}`);

    await fillAndSubmit(user, VALID_EMAIL, VALID_PASSWORD);

    await waitFor(() => expect(router.state.location.pathname).toBe('/w'));
    expect(router.state.location.search).toBe('');
  });

  it('does not apply the 15 character minimum to an existing password', async () => {
    const { user } = await openSignIn();

    await fillAndSubmit(user, VALID_EMAIL, 'a');

    await waitFor(() => expect(requestsTo(fetchMock, SIGN_IN)).toBe(1));
  });
});

describe('SignInPage cache', () => {
  it('drops what was read for an earlier user of the tab', async () => {
    const { user, router, queryClient } = await openSignIn();
    queryClient.setQueryData(QUERY_KEYS.workspace('w-earlier'), { name: 'Earlier' });

    await fillAndSubmit(user, VALID_EMAIL, VALID_PASSWORD);

    await waitFor(() => expect(router.state.location.pathname).not.toBe('/signin'));
    expect(queryClient.getQueryData(QUERY_KEYS.workspace('w-earlier'))).toBeUndefined();
  });
});

describe('SignInPage forgot password link', () => {
  it('links to /forgot-password between the password toggle and the sign-in button', async () => {
    await openSignIn();

    const link = screen.getByRole('link', { name: 'Forgot password?' });
    const toggle = screen.getByRole('button', { name: 'Show password' });
    const submit = screen.getByRole('button', { name: 'Sign in' });
    expect(link).toHaveAttribute('href', '/forgot-password');
    expect(toggle.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(link.compareDocumentPosition(submit) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('opens /forgot-password without carrying the typed email', async () => {
    const { user, router } = await openSignIn();
    await user.type(screen.getByLabelText('Email'), 'ada@example.com');

    await user.click(screen.getByRole('link', { name: 'Forgot password?' }));

    expect(router.state.location.pathname).toBe('/forgot-password');
    expect(router.state.location.search).toBe('');
    expect(router.state.location.state).toBeNull();
    expect(await screen.findByLabelText('Email')).toHaveValue('');
  });

  it('is not shown to a signed-in presenter, who is redirected', async () => {
    installFetch({
      'GET /api/me': () => jsonResponse(200, meResponseBody()),
      'GET /api/workspaces': pending,
    });
    const { router } = renderApp('/signin');

    await waitFor(() => expect(router.state.location.pathname).toBe('/w'));
    expect(screen.queryByRole('link', { name: 'Forgot password?' })).not.toBeInTheDocument();
  });
});

describe('SignInPage password reset message', () => {
  const MESSAGE = 'Your password has been changed. Sign in with your new password.';

  it('shows the message after the heading and before the form for the reset state', async () => {
    await openSignIn({ pathname: '/signin', state: { passwordReset: true } });

    const status = screen.getByRole('status');
    expect(status).toHaveTextContent(MESSAGE);
    const heading = screen.getByRole('heading', { level: 1 });
    const form = screen.getByLabelText('Email').closest('form');
    expect(heading.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      status.compareDocumentPosition(form as Node) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it.each([
    ['no state', undefined],
    ['another value', { passwordReset: 'yes' }],
    ['another key', { other: true }],
    ['false', { passwordReset: false }],
  ])('shows no message for %s', async (_label, state) => {
    await openSignIn({ pathname: '/signin', state });

    expect(screen.queryByText(MESSAGE)).not.toBeInTheDocument();
  });

  it('removes the message when the form is submitted', async () => {
    installSignIn(() => apiErrorResponse(401, 'invalid_credentials'));
    const { user } = await openSignIn({ pathname: '/signin', state: { passwordReset: true } });

    await fillAndSubmit(user, VALID_EMAIL, VALID_PASSWORD);

    expect(await screen.findByRole('alert')).toHaveTextContent('Email or password is incorrect.');
    expect(screen.queryByText(MESSAGE)).not.toBeInTheDocument();
  });

  it('removes the message on a submit that fails validation, shows the field errors and sends nothing', async () => {
    const { user } = await openSignIn({ pathname: '/signin', state: { passwordReset: true } });

    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(screen.queryByText(MESSAGE)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Email')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Password')).toHaveAttribute('aria-invalid', 'true');
    expect(requestsTo(fetchMock, SIGN_IN)).toBe(0);
  });

  it('shows the form, not a redirect, when the cached session was set to signed out', async () => {
    installFetch({ 'GET /api/me': () => new Promise<Response>(() => undefined) });
    const { queryClient, router } = renderApp({
      pathname: '/signin',
      state: { passwordReset: true },
    });
    queryClient.setQueryData(QUERY_KEYS.me, null);

    expect(await screen.findByLabelText('Password')).toBeVisible();
    expect(router.state.location.pathname).toBe('/signin');
  });
});

describe('SignInPage validation', () => {
  it('sends nothing and marks both fields for an empty form, focusing the email field', async () => {
    const { user } = await openSignIn();

    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    const email = screen.getByLabelText('Email');
    const password = screen.getByLabelText('Password');
    expect(email).toHaveAccessibleDescription('Enter a valid email address.');
    expect(email).toHaveAttribute('aria-invalid', 'true');
    expect(password).toHaveAccessibleDescription('Enter your password.');
    expect(password).toHaveAttribute('aria-invalid', 'true');
    expect(email).toHaveFocus();
    expect(requestsTo(fetchMock, SIGN_IN)).toBe(0);
  });

  it('focuses the password field when only the password is empty', async () => {
    const { user } = await openSignIn();

    await fillAndSubmit(user, 'ada@example.com', '');

    expect(screen.getByLabelText('Password')).toHaveFocus();
    expect(screen.getByLabelText('Email')).not.toHaveAttribute('aria-invalid');
  });

  it('rejects an invalid email address without a request', async () => {
    const { user } = await openSignIn();

    await fillAndSubmit(user, 'not-an-email', VALID_PASSWORD);

    expect(screen.getByLabelText('Email')).toHaveAccessibleDescription(
      'Enter a valid email address.',
    );
    expect(requestsTo(fetchMock, SIGN_IN)).toBe(0);
  });

  it('removes the errors once the values are corrected and submitted', async () => {
    installSignIn(() => new Promise<Response>(() => undefined));
    const { user } = await openSignIn();
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(screen.getByLabelText('Email')).toHaveAttribute('aria-invalid', 'true');

    await fillAndSubmit(user, 'ada@example.com', VALID_PASSWORD);

    await waitFor(() => expect(requestsTo(fetchMock, SIGN_IN)).toBe(1));
    expect(screen.getByLabelText('Email')).not.toHaveAttribute('aria-invalid');
    expect(screen.getByLabelText('Password')).not.toHaveAttribute('aria-invalid');
  });
});

describe('SignInPage refusals', () => {
  it('shows one generic message for invalid credentials, marks no field and clears the password', async () => {
    installSignIn(() => apiErrorResponse(401, 'invalid_credentials'));
    const { user, router } = await openSignIn();

    await fillAndSubmit(user, VALID_EMAIL, VALID_PASSWORD);

    expect(await screen.findByRole('alert')).toHaveTextContent('Email or password is incorrect.');
    expect(screen.getByLabelText('Email')).not.toHaveAttribute('aria-invalid');
    expect(screen.getByLabelText('Password')).not.toHaveAttribute('aria-invalid');
    expect(screen.getByLabelText('Password')).toHaveValue('');
    expect(router.state.location.pathname).toBe('/signin');
    expect(screen.queryByText('Server text')).not.toBeInTheDocument();
  });

  it('announces a repeated refusal by replacing the alert element', async () => {
    installSignIn(() => apiErrorResponse(401, 'invalid_credentials'));
    const { user } = await openSignIn();
    await fillAndSubmit(user, VALID_EMAIL, VALID_PASSWORD);
    const first = await screen.findByRole('alert');

    await user.type(screen.getByLabelText('Password'), VALID_PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
  });

  it('announces repeated field errors by replacing the alert elements', async () => {
    const { user } = await openSignIn();
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    const first = screen.getAllByRole('alert');

    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    const second = screen.getAllByRole('alert');
    expect(first).toHaveLength(2);
    expect(second).toHaveLength(2);
    for (const element of second) expect(first).not.toContain(element);
  });

  it('explains an unverified account and resends with the entered address', async () => {
    installSignIn(() => apiErrorResponse(403, 'email_not_verified'), { [RESEND]: ok });
    const { user } = await openSignIn();

    await fillAndSubmit(user, VALID_EMAIL, VALID_PASSWORD);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Verify your email before signing in. We sent you a new link.',
    );
    await user.click(screen.getByRole('button', { name: 'Send another link' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'If this address needs verifying, we sent a new link.',
    );
    expect(bodiesSentTo(fetchMock, RESEND)).toEqual([
      { email: 'ada@example.com', callbackURL: '/verify-email' },
    ]);
  });

  it('says "too many requests" when the resend is rate limited', async () => {
    installSignIn(() => apiErrorResponse(403, 'email_not_verified'), {
      [RESEND]: () => apiErrorResponse(429, 'rate_limited'),
    });
    const { user } = await openSignIn();
    await fillAndSubmit(user, VALID_EMAIL, VALID_PASSWORD);
    await screen.findByRole('button', { name: 'Send another link' });

    await user.click(screen.getByRole('button', { name: 'Send another link' }));

    expect(
      await screen.findByText('Too many requests. Wait a minute and try again.'),
    ).toBeVisible();
  });

  it('says something went wrong when the resend fails', async () => {
    installSignIn(() => apiErrorResponse(403, 'email_not_verified'), {
      [RESEND]: () => apiErrorResponse(500, 'internal_error'),
    });
    const { user } = await openSignIn();
    await fillAndSubmit(user, VALID_EMAIL, VALID_PASSWORD);
    await screen.findByRole('button', { name: 'Send another link' });

    await user.click(screen.getByRole('button', { name: 'Send another link' }));

    expect(await screen.findByText('Something went wrong. Try again.')).toBeVisible();
  });

  it('sends one resend for a double click, shows a busy label and keeps focus on the button', async () => {
    let release: (response: Response) => void = () => undefined;
    installSignIn(() => apiErrorResponse(403, 'email_not_verified'), {
      [RESEND]: () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    });
    const { user } = await openSignIn();
    await fillAndSubmit(user, VALID_EMAIL, VALID_PASSWORD);

    await user.click(await screen.findByRole('button', { name: 'Send another link' }));
    const busy = await screen.findByRole('button', { name: 'Sending...' });
    await user.click(busy);
    await user.keyboard('{Enter}');

    expect(requestsTo(fetchMock, RESEND)).toBe(1);
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(busy).toHaveAttribute('aria-disabled', 'true');
    expect(busy).not.toBeDisabled();
    expect(busy).toHaveFocus();
    release(jsonResponse(200, {}));
    expect(await screen.findByRole('status')).toBeInTheDocument();
  });

  it('allows a second resend after the first one failed', async () => {
    let attempts = 0;
    installSignIn(() => apiErrorResponse(403, 'email_not_verified'), {
      [RESEND]: (init) => (attempts++ === 0 ? apiErrorResponse(500, 'internal_error') : ok(init)),
    });
    const { user } = await openSignIn();
    await fillAndSubmit(user, VALID_EMAIL, VALID_PASSWORD);
    await user.click(await screen.findByRole('button', { name: 'Send another link' }));
    expect(await screen.findByText('Something went wrong. Try again.')).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Send another link' }));

    expect(await screen.findByRole('status')).toHaveTextContent('we sent a new link');
    expect(requestsTo(fetchMock, RESEND)).toBe(2);
  });

  it('resends to the address that was submitted even if the field changed meanwhile', async () => {
    let release: (response: Response) => void = () => undefined;
    installSignIn(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
      { [RESEND]: ok },
    );
    const { user } = await openSignIn();
    await fillAndSubmit(user, VALID_EMAIL, VALID_PASSWORD);
    await user.clear(screen.getByLabelText('Email'));
    await user.type(screen.getByLabelText('Email'), 'other@example.com');

    release(apiErrorResponse(403, 'email_not_verified'));
    await user.click(await screen.findByRole('button', { name: 'Send another link' }));

    await waitFor(() =>
      expect(bodiesSentTo(fetchMock, RESEND)).toEqual([
        { email: 'ada@example.com', callbackURL: '/verify-email' },
      ]),
    );
  });

  it('hides the resend button after the next failed attempt of another kind', async () => {
    let attempts = 0;
    installSignIn(() =>
      attempts++ === 0
        ? apiErrorResponse(403, 'email_not_verified')
        : apiErrorResponse(401, 'invalid_credentials'),
    );
    const { user } = await openSignIn();
    await fillAndSubmit(user, VALID_EMAIL, VALID_PASSWORD);
    await screen.findByRole('button', { name: 'Send another link' });

    await user.type(screen.getByLabelText('Password'), VALID_PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    await screen.findByText('Email or password is incorrect.');
    expect(screen.queryByRole('button', { name: 'Send another link' })).not.toBeInTheDocument();
  });

  it('shows the rate limit message for 429 and keeps the values', async () => {
    installSignIn(() => apiErrorResponse(429, 'rate_limited'));
    const { user } = await openSignIn();

    await fillAndSubmit(user, VALID_EMAIL, VALID_PASSWORD);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many attempts. Wait a minute and try again.',
    );
    expect(screen.getByLabelText('Password')).toHaveValue(VALID_PASSWORD);
  });

  it('maps a validation_failed detail onto its field', async () => {
    installSignIn(() =>
      apiErrorResponse(400, 'validation_failed', [{ path: 'email', message: 'x' }]),
    );
    const { user } = await openSignIn();

    await fillAndSubmit(user, VALID_EMAIL, VALID_PASSWORD);

    await waitFor(() =>
      expect(screen.getByLabelText('Email')).toHaveAccessibleDescription(
        'Enter a valid email address.',
      ),
    );
    expect(screen.getByLabelText('Email')).toHaveFocus();
  });

  it('shows a form-level message for validation_failed without known fields', async () => {
    installSignIn(() => apiErrorResponse(400, 'validation_failed', []));
    const { user } = await openSignIn();

    await fillAndSubmit(user, VALID_EMAIL, VALID_PASSWORD);

    expect(await screen.findByRole('alert')).toHaveTextContent('Check your details and try again.');
  });

  it.each([
    ['a 500', () => apiErrorResponse(500, 'internal_error')],
    ['a non-JSON 502', () => new Response('bad gateway', { status: 502 })],
  ])('shows the generic message for %s', async (_label, handler) => {
    installSignIn(handler);
    const { user } = await openSignIn();

    await fillAndSubmit(user, VALID_EMAIL, VALID_PASSWORD);

    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong. Try again.');
  });

  it('shows the generic message for a network failure and allows a new attempt', async () => {
    let attempts = 0;
    installSignIn(() => {
      attempts++;
      if (attempts === 1) throw new TypeError('network');
      return jsonResponse(200, {});
    });
    const { user, router } = await openSignIn();

    await fillAndSubmit(user, VALID_EMAIL, VALID_PASSWORD);
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong. Try again.');
    expect(screen.getByRole('button', { name: 'Sign in' })).not.toHaveAttribute('aria-busy');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/w'));
    expect(requestsTo(fetchMock, SIGN_IN)).toBe(2);
  });
});

describe('SignInPage in-flight state', () => {
  it('sends one request for a double submit and shows a busy label without disabling', async () => {
    let release: (response: Response) => void = () => undefined;
    installSignIn(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    const { user } = await openSignIn();
    await user.type(screen.getByLabelText('Email'), VALID_EMAIL);
    await user.type(screen.getByLabelText('Password'), VALID_PASSWORD);

    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    const busy = await screen.findByRole('button', { name: 'Signing in...' });
    await user.click(busy);
    await user.keyboard('{Enter}');

    expect(requestsTo(fetchMock, SIGN_IN)).toBe(1);
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(busy).toHaveAttribute('aria-disabled', 'true');
    expect(busy).not.toBeDisabled();
    expect(busy).toHaveFocus();
    release(jsonResponse(200, {}));
  });

  it('submits with Enter from a field', async () => {
    const { user } = await openSignIn();
    await user.type(screen.getByLabelText('Email'), VALID_EMAIL);
    await user.type(screen.getByLabelText('Password'), `${VALID_PASSWORD}{Enter}`);

    await waitFor(() => expect(requestsTo(fetchMock, SIGN_IN)).toBe(1));
  });
});

describe('SignInPage with an active session', () => {
  it('redirects a signed-in presenter to the safe next path without showing the form', async () => {
    installFetch({ 'GET /api/me': () => jsonResponse(200, meResponseBody()) });
    const { router } = renderApp('/signin?next=%2Fjoin');

    await waitFor(() => expect(router.state.location.pathname).toBe('/join'));
    expect(screen.queryByLabelText('Password')).not.toBeInTheDocument();
  });

  it('redirects a signed-in presenter with an unsafe next to the default destination', async () => {
    installFetch({
      'GET /api/me': () => jsonResponse(200, meResponseBody()),
      'GET /api/workspaces': pending,
    });
    const { router } = renderApp('/signin?next=https%3A%2F%2Fevil.example%2F');

    await waitFor(() => expect(router.state.location.pathname).toBe('/w'));
  });

  it.each(['/signin', '/signup', '/verify-email', '/signup/check-email'])(
    'redirects a signed-in presenter with the auth page %s as next to /w',
    async (next) => {
      installFetch({
        'GET /api/me': () => jsonResponse(200, meResponseBody()),
        'GET /api/workspaces': pending,
      });
      const { router } = renderApp(`/signin?next=${encodeURIComponent(next)}`);

      await waitFor(() => expect(router.state.location.pathname).toBe('/w'));
      expect(router.state.historyAction).toBe('REPLACE');
    },
  );

  it('does not show the form while the session check is pending', () => {
    installFetch({ 'GET /api/me': () => new Promise<Response>(() => undefined) });
    renderApp('/signin');

    expect(screen.queryByLabelText('Password')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Loading...');
  });

  it('shows the form when the session check fails', async () => {
    installFetch({ 'GET /api/me': () => apiErrorResponse(500, 'internal_error') });
    renderApp('/signin');

    expect(await screen.findByLabelText('Password')).toBeInTheDocument();
  });

  it('makes no request besides the session check until the form is submitted', async () => {
    await openSignIn();

    expect(requestsBesidesSession(fetchMock)).toEqual([]);
  });
});

const INVITE_NEXT = `?next=${encodeURIComponent(`/invite/${TOKEN}`)}`;
const PREVIEW = `GET /api/invitations/${TOKEN}`;
const UNSAFE_NEXT = [
  'https://evil.example/x',
  '//evil.example',
  '/\\evil.example',
  'javascript:alert(1)',
  '/signin',
  `/${'a'.repeat(2048)}`,
];

describe('SignInPage with an invitation next (AC-13, AC-18)', () => {
  const previewStub = { [PREVIEW]: pending };

  it('prefills the invited email from navigation state and keeps it editable', async () => {
    installSignIn(ok, previewStub);
    const { user } = await openSignIn({
      pathname: '/signin',
      search: INVITE_NEXT,
      state: { email: 'invited@example.com' },
    });

    expect(screen.getByLabelText('Email')).toHaveValue('invited@example.com');
    expect(requestsTo(fetchMock, PREVIEW)).toBe(0);
    await user.type(screen.getByLabelText('Email'), 'x');
    expect(screen.getByLabelText('Email')).toHaveValue('invited@example.comx');
  });

  it('never reads the email from the URL', async () => {
    installSignIn(ok, previewStub);
    await openSignIn(`/signin${INVITE_NEXT}&email=evil%40example.com`);

    expect(screen.getByLabelText('Email')).toHaveValue('');
  });

  it('keeps next and the email state on the Create an account link', async () => {
    installSignIn(ok, previewStub);
    const { user, router } = await openSignIn({
      pathname: '/signin',
      search: INVITE_NEXT,
      state: { email: 'invited@example.com' },
    });
    const link = screen.getByRole('link', { name: 'Create an account' });

    expect(link).toHaveAttribute('href', `/signup${INVITE_NEXT}`);
    await user.click(link);

    await screen.findByRole('heading', { level: 1, name: 'Create an account' });
    expect(router.state.location.state).toEqual({ email: 'invited@example.com' });
    expect(screen.getByLabelText('Email')).toHaveValue('invited@example.com');
  });

  it.each(UNSAFE_NEXT)('leaves next off the Create an account link for %s', async (next) => {
    installSignIn(ok);
    await openSignIn(`/signin?next=${encodeURIComponent(next)}`);

    expect(screen.getByRole('link', { name: 'Create an account' })).toHaveAttribute(
      'href',
      '/signup',
    );
  });

  it('replaces the location with the invitation after a successful sign-in', async () => {
    installSignIn(ok, previewStub);
    const { user, router } = await openSignIn(`/signin${INVITE_NEXT}`);

    await fillAndSubmit(user, VALID_EMAIL, VALID_PASSWORD);

    await waitFor(() => expect(router.state.location.pathname).toBe(`/invite/${TOKEN}`));
    expect(router.state.historyAction).toBe('REPLACE');
  });

  it.each(UNSAFE_NEXT)('goes to /w after sign-in with the unsafe next %s', async (next) => {
    installSignIn(ok);
    const { user, router } = await openSignIn(`/signin?next=${encodeURIComponent(next)}`);

    await fillAndSubmit(user, VALID_EMAIL, VALID_PASSWORD);

    await waitFor(() => expect(router.state.location.pathname).toBe('/w'));
    expect(router.state.location.search).toBe('');
  });

  it('resends with the invitation callback when the sign-in answers email_not_verified', async () => {
    installSignIn(() => apiErrorResponse(403, 'email_not_verified'), {
      ...previewStub,
      [RESEND]: ok,
    });
    const { user } = await openSignIn(`/signin${INVITE_NEXT}`);
    await fillAndSubmit(user, VALID_EMAIL, VALID_PASSWORD);

    await user.click(await screen.findByRole('button', { name: 'Send another link' }));

    await screen.findByRole('status');
    expect(bodiesSentTo(fetchMock, RESEND)).toEqual([
      { email: 'ada@example.com', callbackURL: `/verify-email?next=%2Finvite%2F${TOKEN}` },
    ]);
  });

  it.each([...UNSAFE_NEXT, '/account', `/invite/${TOKEN}?x=1`, `/invite/${'T'.repeat(42)}`])(
    'resends with the plain callback for the next %s',
    async (next) => {
      installSignIn(() => apiErrorResponse(403, 'email_not_verified'), { [RESEND]: ok });
      const { user } = await openSignIn(`/signin?next=${encodeURIComponent(next)}`);
      await fillAndSubmit(user, VALID_EMAIL, VALID_PASSWORD);

      await user.click(await screen.findByRole('button', { name: 'Send another link' }));

      await screen.findByRole('status');
      expect(bodiesSentTo(fetchMock, RESEND)).toEqual([
        { email: 'ada@example.com', callbackURL: '/verify-email' },
      ]);
    },
  );

  it('sends a signed-in visitor straight to the invitation', async () => {
    installFetch({ 'GET /api/me': signedInAs('Ada'), [PREVIEW]: pending });
    const { router } = renderApp(`/signin${INVITE_NEXT}`);

    await waitFor(() => expect(router.state.location.pathname).toBe(`/invite/${TOKEN}`));
    expect(router.state.historyAction).toBe('REPLACE');
  });
});
