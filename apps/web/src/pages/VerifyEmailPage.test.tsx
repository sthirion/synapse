import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import {
  apiErrorResponse,
  bodiesSentTo,
  installFetch,
  ok,
  pending,
  requestsTo,
  signedInAs,
  signedOut,
} from '../test/fetchMock';
import { renderApp } from '../test/renderApp';
import { TOKEN } from '../test/workspaceFixtures';

const RESEND = 'POST /api/auth/send-verification-email';

describe('VerifyEmailPage with an error', () => {
  it('explains an expired link', async () => {
    installFetch({ 'GET /api/me': signedOut });
    renderApp('/verify-email?error=TOKEN_EXPIRED');

    expect(
      screen.getByRole('heading', { level: 1, name: 'Verification link expired' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/older than 24 hours/)).toBeInTheDocument();
    expect(document.title).toBe('Verify your email - Synapse');
    await screen.findByRole('link', { name: 'Sign in' });
  });

  it.each(['INVALID_TOKEN', 'USER_NOT_FOUND', 'SOMETHING_ELSE', '%3Cb%3Ex'])(
    'explains an invalid link for %s without showing the code',
    async (code) => {
      installFetch({ 'GET /api/me': signedOut });
      renderApp(`/verify-email?error=${code}`);

      expect(
        screen.getByRole('heading', { level: 1, name: 'Verification link not valid' }),
      ).toBeInTheDocument();
      expect(screen.getByText(/already used or is incomplete/)).toBeInTheDocument();
      expect(screen.queryByText(decodeURIComponent(code))).not.toBeInTheDocument();
      await screen.findByRole('link', { name: 'Sign in' });
    },
  );

  it('offers an empty resend form and a link to sign-in', async () => {
    installFetch({ 'GET /api/me': signedOut });
    renderApp('/verify-email?error=TOKEN_EXPIRED');

    expect(screen.getByLabelText('Email')).toHaveValue('');
    const link = screen.getByRole('link', { name: 'Go to sign in' });
    expect(link).toHaveAttribute('href', '/signin');
    // `.button` carries the 2.75 rem minimum height and width.
    expect(link).toHaveClass('button');
    await screen.findByRole('link', { name: 'Sign in' });
  });

  it('resends with the typed address and shows the neutral message', async () => {
    const fetchMock = installFetch({ 'GET /api/me': signedOut, [RESEND]: ok });
    const user = userEvent.setup();
    renderApp('/verify-email?error=INVALID_TOKEN');

    await user.type(screen.getByLabelText('Email'), 'ada@example.com');
    await user.click(screen.getByRole('button', { name: 'Send a new link' }));

    expect(await screen.findByRole('status')).toHaveTextContent(
      'If this address needs verifying, we sent a new link.',
    );
    expect(bodiesSentTo(fetchMock, RESEND)).toEqual([
      { email: 'ada@example.com', callbackURL: '/verify-email' },
    ]);
  });

  it('shows the rate limit message when the resend is limited', async () => {
    installFetch({
      'GET /api/me': signedOut,
      [RESEND]: () => apiErrorResponse(429, 'rate_limited'),
    });
    const user = userEvent.setup();
    renderApp('/verify-email?error=INVALID_TOKEN');

    await user.type(screen.getByLabelText('Email'), 'ada@example.com');
    await user.click(screen.getByRole('button', { name: 'Send a new link' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many requests. Wait a minute and try again.',
    );
  });

  it('does not treat an empty error parameter as an error', async () => {
    installFetch({ 'GET /api/me': signedInAs('Ada'), 'GET /api/workspaces': pending });
    const { router } = renderApp('/verify-email?error=');

    await waitFor(() => expect(router.state.location.pathname).toBe('/w'));
  });
});

describe('VerifyEmailPage without an error', () => {
  it('shows a verifying status while the session is checked', () => {
    installFetch({ 'GET /api/me': () => new Promise<Response>(() => undefined) });
    const { router } = renderApp('/verify-email');

    expect(screen.getByRole('status')).toHaveTextContent('Verifying...');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(router.state.location.pathname).toBe('/verify-email');
  });

  it('replaces the location with the default destination and shows the display name', async () => {
    installFetch({ 'GET /api/me': signedInAs('Ada'), 'GET /api/workspaces': pending });
    const { router } = renderApp('/verify-email');

    await waitFor(() => expect(router.state.location.pathname).toBe('/w'));

    expect(router.state.historyAction).toBe('REPLACE');
    expect(await screen.findByRole('button', { name: 'Ada' })).toBeInTheDocument();
  });

  it('replaces the location with the sign-in page when there is no session', async () => {
    const fetchMock = installFetch({ 'GET /api/me': signedOut });
    const { router } = renderApp('/verify-email');

    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));

    expect(requestsTo(fetchMock, 'GET /api/me')).toBe(1);
  });

  it('asks the server again instead of trusting a cached signed-out answer', async () => {
    let verified = false;
    const fetchMock = installFetch({
      'GET /api/me': (init) => (verified ? signedInAs('Ada')(init) : signedOut(init)),
      'GET /api/workspaces': pending,
    });
    const { router } = renderApp('/join');
    await waitFor(() => expect(requestsTo(fetchMock, 'GET /api/me')).toBe(1));
    await screen.findByRole('link', { name: 'Sign in' });
    verified = true;

    await act(() => router.navigate('/verify-email'));

    await waitFor(() => expect(router.state.location.pathname).toBe('/w'));
    expect(requestsTo(fetchMock, 'GET /api/me')).toBe(2);
  });

  it('replaces the location when sending the visitor to sign-in', async () => {
    installFetch({ 'GET /api/me': signedOut });
    const { router } = renderApp('/verify-email');

    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));

    expect(router.state.historyAction).toBe('REPLACE');
  });

  it('shows an error with a retry button and recovers on retry', async () => {
    let failing = true;
    installFetch({
      'GET /api/me': (init) =>
        failing ? apiErrorResponse(500, 'internal_error') : signedInAs('Ada')(init),
      'GET /api/workspaces': pending,
    });
    const user = userEvent.setup();
    const { router } = renderApp('/verify-email');

    await screen.findByText('We could not check your session.');
    expect(router.state.location.pathname).toBe('/verify-email');
    failing = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/w'));
  });
});

const INVITE = `/invite/${TOKEN}`;
const NEXT = (value: string) => `next=${encodeURIComponent(value)}`;
const PREVIEW = `GET /api/invitations/${TOKEN}`;

describe('VerifyEmailPage with next (AC-14, AC-18)', () => {
  it('replaces the location with the invitation for a signed-in visitor', async () => {
    installFetch({ 'GET /api/me': signedInAs('Ada'), [PREVIEW]: pending });
    const { router } = renderApp(`/verify-email?${NEXT(INVITE)}`);

    await waitFor(() => expect(router.state.location.pathname).toBe(INVITE));
    expect(router.state.historyAction).toBe('REPLACE');
  });

  it('follows another safe next', async () => {
    installFetch({ 'GET /api/me': signedInAs('Ada') });
    const { router } = renderApp(`/verify-email?${NEXT('/account')}`);

    await waitFor(() => expect(router.state.location.pathname).toBe('/account'));
  });

  it.each([
    ['another origin', 'https://evil.example/x'],
    ['a protocol-relative URL', '//evil.example'],
    ['a backslash', '/\\evil.example'],
    ['a script URL', 'javascript:alert(1)'],
    ['an auth page', '/signin'],
    ['over 2048 characters', `/${'a'.repeat(2048)}`],
  ])('goes to /w for %s', async (_label, next) => {
    installFetch({ 'GET /api/me': signedInAs('Ada'), 'GET /api/workspaces': pending });
    const { router } = renderApp(`/verify-email?${NEXT(next)}`);

    await waitFor(() => expect(router.state.location.pathname).toBe('/w'));
    expect(router.state.location.search).toBe('');
  });

  it('keeps the safe next when sending a signed-out visitor to sign-in', async () => {
    installFetch({ 'GET /api/me': signedOut });
    const { router } = renderApp(`/verify-email?${NEXT(INVITE)}`);

    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));
    expect(router.state.location.search).toBe(`?${NEXT(INVITE)}`);
    expect(router.state.historyAction).toBe('REPLACE');
  });

  it('sends a signed-out visitor with an unsafe next to plain sign-in', async () => {
    installFetch({ 'GET /api/me': signedOut });
    const { router } = renderApp(`/verify-email?${NEXT('//evil.example')}`);

    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));
    expect(router.state.location.search).toBe('');
  });

  it('keeps the invitation on the sign-in link and the resend callback after an error', async () => {
    const fetchMock = installFetch({ 'GET /api/me': signedOut, [RESEND]: ok });
    const user = userEvent.setup();
    renderApp(`/verify-email?error=TOKEN_EXPIRED&${NEXT(INVITE)}`);

    expect(screen.getByRole('link', { name: 'Go to sign in' })).toHaveAttribute(
      'href',
      `/signin?${NEXT(INVITE)}`,
    );
    await user.type(screen.getByLabelText('Email'), 'ada@example.com');
    await user.click(screen.getByRole('button', { name: 'Send a new link' }));

    await screen.findByRole('status');
    expect(bodiesSentTo(fetchMock, RESEND)).toEqual([
      { email: 'ada@example.com', callbackURL: `/verify-email?next=%2Finvite%2F${TOKEN}` },
    ]);
  });

  it.each([
    ['an unsafe next', '//evil.example'],
    ['another safe path', '/account'],
    ['a query on the invitation', `${INVITE}?x=1`],
    ['a short token', `/invite/${'T'.repeat(42)}`],
  ])('keeps the plain callback after an error with %s', async (_label, next) => {
    const fetchMock = installFetch({ 'GET /api/me': signedOut, [RESEND]: ok });
    const user = userEvent.setup();
    renderApp(`/verify-email?error=INVALID_TOKEN&${NEXT(next)}`);

    await user.type(screen.getByLabelText('Email'), 'ada@example.com');
    await user.click(screen.getByRole('button', { name: 'Send a new link' }));

    await screen.findByRole('status');
    expect(bodiesSentTo(fetchMock, RESEND)).toEqual([
      { email: 'ada@example.com', callbackURL: '/verify-email' },
    ]);
  });

  it('keeps the plain sign-in link after an error with an unsafe next', async () => {
    installFetch({ 'GET /api/me': signedOut });
    renderApp(`/verify-email?error=INVALID_TOKEN&${NEXT('//evil.example')}`);

    expect(screen.getByRole('link', { name: 'Go to sign in' })).toHaveAttribute('href', '/signin');
    await screen.findByRole('link', { name: 'Sign in' });
  });
});

describe('VerifyEmailPage with a token', () => {
  const CONFIRM = 'POST /api/auth/verify-email';
  const LINK = '/verify-email?token=sign.up.token';
  const BUTTON = { name: 'Confirm email address' };

  it('asks for the password and keeps the token out of the address bar', async () => {
    const fetchMock = installFetch({ 'GET /api/me': signedOut, [CONFIRM]: ok });
    const { router } = renderApp(`${LINK}&next=%2Fw`);

    expect(
      screen.getByRole('heading', { level: 1, name: 'Confirm your email address' }),
    ).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.search).toBe('?next=%2Fw'));
    expect(bodiesSentTo(fetchMock, CONFIRM)).toEqual([]);
  });

  it('sends the token with the password and goes on to the page in next', async () => {
    let confirmed = false;
    const fetchMock = installFetch({
      'GET /api/me': (init) => (confirmed ? signedInAs()(init) : signedOut(init)),
      [CONFIRM]: (init) => {
        confirmed = true;
        return ok(init);
      },
    });
    const user = userEvent.setup();
    const { router } = renderApp(`${LINK}&next=%2Faccount`);

    await user.type(screen.getByLabelText('Password'), 'correct horse battery staple');
    await user.click(screen.getByRole('button', BUTTON));

    await waitFor(() => expect(router.state.location.pathname).toBe('/account'));
    expect(bodiesSentTo(fetchMock, CONFIRM)).toEqual([
      { token: 'sign.up.token', password: 'correct horse battery staple' },
    ]);
  });

  it('says that the password is wrong, clears it and keeps the form', async () => {
    installFetch({
      'GET /api/me': signedOut,
      [CONFIRM]: () => apiErrorResponse(401, 'invalid_credentials'),
    });
    const user = userEvent.setup();
    renderApp(LINK);

    await user.type(screen.getByLabelText('Password'), 'not the password');
    await user.click(screen.getByRole('button', BUTTON));

    expect(await screen.findByRole('alert')).toHaveTextContent('The password is incorrect.');
    expect(screen.getByLabelText('Password')).toHaveValue('');
  });

  it('shows the invalid link view when the server refuses the link', async () => {
    installFetch({
      'GET /api/me': signedOut,
      [CONFIRM]: () => apiErrorResponse(400, 'invalid_token'),
    });
    const user = userEvent.setup();
    renderApp(LINK);

    await user.type(screen.getByLabelText('Password'), 'correct horse battery staple');
    await user.click(screen.getByRole('button', BUTTON));

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Verification link not valid' }),
    ).toBeInTheDocument();
  });
});
