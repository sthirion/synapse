import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, type Mock } from 'vitest';
import {
  apiErrorResponse,
  bodiesSentTo,
  installFetch,
  jsonResponse,
  ok,
  requestsTo,
  signedOut,
  type Handler,
} from '../test/fetchMock';
import { renderApp } from '../test/renderApp';
import { TOKEN } from '../test/workspaceFixtures';

const RESEND = 'POST /api/auth/send-verification-email';

let fetchMock: Mock<typeof fetch>;

function install(resendHandler: Handler) {
  fetchMock = installFetch({ 'GET /api/me': signedOut, [RESEND]: resendHandler });
}

beforeEach(() => {
  install(ok);
});

describe('CheckEmailPage', () => {
  it('has one h1, the title and the 24 hour text', () => {
    renderApp('/signup/check-email');

    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1, name: 'Check your email' })).toBeInTheDocument();
    expect(document.title).toBe('Check your email - Synapse');
    expect(screen.getByText(/valid for 24 hours/)).toBeInTheDocument();
  });

  it('prefills the email from navigation state', () => {
    renderApp({ pathname: '/signup/check-email', state: { email: 'ada@example.com' } });

    expect(screen.getByLabelText('Email')).toHaveValue('ada@example.com');
  });

  it.each([
    ['no state', undefined],
    ['state without an email', {}],
    ['a non-string email', { email: 42 }],
  ])('leaves the email empty with %s', (_label, state) => {
    renderApp({ pathname: '/signup/check-email', state });

    expect(screen.getByLabelText('Email')).toHaveValue('');
  });

  it('never reads the address from the URL', () => {
    renderApp('/signup/check-email?email=evil%40example.com');

    expect(screen.getByLabelText('Email')).toHaveValue('');
  });

  it('sends one resend request and shows the neutral message', async () => {
    const user = userEvent.setup();
    renderApp({ pathname: '/signup/check-email', state: { email: 'ada@example.com' } });

    await user.click(screen.getByRole('button', { name: 'Send a new link' }));

    expect(await screen.findByRole('status')).toHaveTextContent(
      'If this address needs verifying, we sent a new link.',
    );
    expect(bodiesSentTo(fetchMock, RESEND)).toEqual([
      { email: 'ada@example.com', callbackURL: '/verify-email' },
    ]);
  });

  it('normalizes the typed address before sending', async () => {
    const user = userEvent.setup();
    renderApp('/signup/check-email');

    await user.type(screen.getByLabelText('Email'), ' Ada@Example.com ');
    await user.click(screen.getByRole('button', { name: 'Send a new link' }));

    await screen.findByRole('status');
    expect(bodiesSentTo(fetchMock, RESEND)).toEqual([
      { email: 'ada@example.com', callbackURL: '/verify-email' },
    ]);
  });

  it('sends nothing for an invalid email and describes the field', async () => {
    const user = userEvent.setup();
    renderApp('/signup/check-email');

    await user.click(screen.getByRole('button', { name: 'Send a new link' }));

    expect(screen.getByLabelText('Email')).toHaveAccessibleDescription(
      'Enter a valid email address.',
    );
    expect(screen.getByLabelText('Email')).toHaveFocus();
    expect(requestsTo(fetchMock, RESEND)).toBe(0);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('shows the rate limit message for 429 and no success status', async () => {
    install(() => apiErrorResponse(429, 'rate_limited'));
    const user = userEvent.setup();
    renderApp({ pathname: '/signup/check-email', state: { email: 'ada@example.com' } });

    await user.click(screen.getByRole('button', { name: 'Send a new link' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many requests. Wait a minute and try again.',
    );
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it.each([
    ['a 500', () => apiErrorResponse(500, 'internal_error')],
    ['a non-JSON 502', () => new Response('bad', { status: 502 })],
  ])('shows the generic message for %s', async (_label, handler) => {
    install(handler);
    const user = userEvent.setup();
    renderApp({ pathname: '/signup/check-email', state: { email: 'ada@example.com' } });

    await user.click(screen.getByRole('button', { name: 'Send a new link' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong. Try again.');
  });

  it('sends one request for a double submit', async () => {
    let release: (response: Response) => void = () => undefined;
    install(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    const user = userEvent.setup();
    renderApp({ pathname: '/signup/check-email', state: { email: 'ada@example.com' } });

    await user.click(screen.getByRole('button', { name: 'Send a new link' }));
    await user.click(await screen.findByRole('button', { name: 'Sending...' }));

    expect(requestsTo(fetchMock, RESEND)).toBe(1);
    release(jsonResponse(200, {}));
    expect(await screen.findByRole('status')).toBeInTheDocument();
  });
});

describe('CheckEmailPage with a next in state (AC-13, AC-18)', () => {
  async function resend(next: unknown) {
    const user = userEvent.setup();
    renderApp({ pathname: '/signup/check-email', state: { email: 'ada@example.com', next } });
    await user.click(screen.getByRole('button', { name: 'Send a new link' }));
    await screen.findByRole('status');
  }

  it('resends with the invitation callback', async () => {
    await resend(`/invite/${TOKEN}`);

    expect(bodiesSentTo(fetchMock, RESEND)).toEqual([
      { email: 'ada@example.com', callbackURL: `/verify-email?next=%2Finvite%2F${TOKEN}` },
    ]);
  });

  it.each([
    ['another origin', 'https://evil.example/x'],
    ['a protocol-relative URL', '//evil.example'],
    ['an auth page', '/signin'],
    ['a query on the invitation', `/invite/${TOKEN}?x=1`],
    ['a short token', `/invite/${'T'.repeat(42)}`],
    ['another safe path', '/account'],
    ['a non-string', 42],
  ])('resends with the plain callback for %s', async (_label, next) => {
    await resend(next);

    expect(bodiesSentTo(fetchMock, RESEND)).toEqual([
      { email: 'ada@example.com', callbackURL: '/verify-email' },
    ]);
  });
});
