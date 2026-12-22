import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, type Mock } from 'vitest';
import {
  apiErrorResponse,
  bodiesSentTo,
  installFetch,
  jsonResponse,
  ok,
  requestsBesidesSession,
  requestsTo,
  signedInAs,
  signedOut,
  type Handler,
} from '../test/fetchMock';
import { renderApp } from '../test/renderApp';

const REQUEST = 'POST /api/auth/request-password-reset';
const SENT = 'If an account exists for this address, we sent a link to reset your password.';

let fetchMock: Mock<typeof fetch>;

function install(handler: Handler, me: Handler = signedOut) {
  fetchMock = installFetch({ 'GET /api/me': me, [REQUEST]: handler });
}

async function openPage() {
  const user = userEvent.setup();
  const rendered = renderApp('/forgot-password');
  await screen.findByLabelText('Email');
  return { user, ...rendered };
}

async function submitEmail(user: ReturnType<typeof userEvent.setup>, email: string) {
  if (email) await user.type(screen.getByLabelText('Email'), email);
  await user.click(screen.getByRole('button', { name: 'Send reset link' }));
}

beforeEach(() => {
  install(ok);
});

describe('ForgotPasswordPage content', () => {
  it('shows one h1, the title, the intro, an empty email field and a link back to sign in', async () => {
    await openPage();

    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1, name: 'Reset your password' })).toBeVisible();
    expect(document.title).toBe('Reset your password - Synapse');
    expect(screen.getByText(/The link is valid for 30 minutes\.$/)).toBeVisible();
    expect(screen.getByLabelText('Email')).toHaveValue('');
    expect(screen.getByLabelText('Email')).toHaveAttribute('type', 'email');
    expect(screen.getByLabelText('Email')).toHaveAttribute('autocomplete', 'email');
    const back = screen.getByRole('link', { name: 'Back to sign in' });
    expect(back).toHaveAttribute('href', '/signin');
    expect(back).toHaveClass('button', 'button--secondary');
  });

  it('makes no request besides the session check until the form is submitted', async () => {
    await openPage();

    expect(requestsBesidesSession(fetchMock)).toEqual([]);
  });
});

describe('ForgotPasswordPage request', () => {
  it('sends the trimmed lowercased email with the redirect target and shows the neutral status', async () => {
    const { user } = await openPage();

    await submitEmail(user, ' Ada@Example.com ');

    expect(await screen.findByRole('status')).toHaveTextContent(SENT);
    expect(bodiesSentTo(fetchMock, REQUEST)).toEqual([
      { email: 'ada@example.com', redirectTo: '/reset-password' },
    ]);
  });

  it('never repeats the address in the message and keeps it in the field', async () => {
    const { user } = await openPage();

    await submitEmail(user, 'nobody@example.com');

    expect(await screen.findByRole('status')).not.toHaveTextContent('nobody@example.com');
    expect(screen.getByLabelText('Email')).toHaveValue('nobody@example.com');
  });

  it('hides the previous status while a new request is pending', async () => {
    let release: (response: Response) => void = () => undefined;
    let calls = 0;
    install((init) =>
      calls++ === 0
        ? ok(init)
        : new Promise<Response>((resolve) => {
            release = resolve;
          }),
    );
    const { user } = await openPage();
    await submitEmail(user, 'ada@example.com');
    await screen.findByRole('status');

    await user.click(screen.getByRole('button', { name: 'Send reset link' }));

    await screen.findByRole('button', { name: 'Sending...' });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    release(jsonResponse(200, {}));
    expect(await screen.findByRole('status')).toBeInTheDocument();
  });

  it('hides the previous status when the next submit fails validation', async () => {
    const { user } = await openPage();
    await submitEmail(user, 'ada@example.com');
    await screen.findByRole('status');

    await user.clear(screen.getByLabelText('Email'));
    await user.click(screen.getByRole('button', { name: 'Send reset link' }));

    expect(screen.getByLabelText('Email')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('sends one request for a double submit, shows the busy label and keeps focus on the button', async () => {
    let release: (response: Response) => void = () => undefined;
    install(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    const { user } = await openPage();
    await user.type(screen.getByLabelText('Email'), 'ada@example.com');

    await user.click(screen.getByRole('button', { name: 'Send reset link' }));
    const busy = await screen.findByRole('button', { name: 'Sending...' });
    await user.click(busy);
    await user.keyboard('{Enter}');

    expect(requestsTo(fetchMock, REQUEST)).toBe(1);
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(busy).toHaveAttribute('aria-disabled', 'true');
    expect(busy).not.toBeDisabled();
    expect(busy).toHaveFocus();
    release(jsonResponse(200, {}));
    expect(await screen.findByRole('button', { name: 'Send reset link' })).toBeInTheDocument();
  });
});

describe('ForgotPasswordPage validation', () => {
  it.each([
    ['empty', '', 'Enter a valid email address.'],
    ['not an address', 'not-an-email', 'Enter a valid email address.'],
    [
      'over 254 characters',
      `${'a'.repeat(250)}@example.com`,
      'Email must be at most 254 characters.',
    ],
  ])('sends nothing for an %s email and focuses the field', async (_label, email, message) => {
    const { user } = await openPage();

    await submitEmail(user, email);

    const field = screen.getByLabelText('Email');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveAccessibleDescription(message);
    expect(field).toHaveFocus();
    expect(requestsTo(fetchMock, REQUEST)).toBe(0);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});

describe('ForgotPasswordPage failures', () => {
  it('shows the rate limit alert for 429, no status, and keeps the email', async () => {
    install(() => apiErrorResponse(429, 'rate_limited'));
    const { user } = await openPage();

    await submitEmail(user, 'ada@example.com');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many requests. Wait a minute and try again.',
    );
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Email')).toHaveValue('ada@example.com');
  });

  it('maps a validation_failed detail on email onto the field', async () => {
    install(() => apiErrorResponse(400, 'validation_failed', [{ path: 'email', message: 'x' }]));
    const { user } = await openPage();

    await submitEmail(user, 'ada@example.com');

    await waitFor(() =>
      expect(screen.getByLabelText('Email')).toHaveAccessibleDescription(
        'Enter a valid email address.',
      ),
    );
    expect(screen.getByLabelText('Email')).toHaveFocus();
  });

  it('shows a form-level message for validation_failed without known fields', async () => {
    install(() => apiErrorResponse(400, 'validation_failed', []));
    const { user } = await openPage();

    await submitEmail(user, 'ada@example.com');

    expect(await screen.findByRole('alert')).toHaveTextContent('Check your details and try again.');
  });

  it.each([
    ['a 403 origin_rejected', () => apiErrorResponse(403, 'origin_rejected')],
    ['a 500', () => apiErrorResponse(500, 'internal_error')],
    ['a non-JSON 502', () => new Response('bad gateway', { status: 502 })],
    [
      'a network failure',
      () => {
        throw new TypeError('network');
      },
    ],
  ])('shows the generic alert for %s and keeps the email', async (_label, handler) => {
    install(handler);
    const { user } = await openPage();

    await submitEmail(user, 'ada@example.com');

    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong. Try again.');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Email')).toHaveValue('ada@example.com');
  });

  it('replaces the alert element on a repeated failed submit', async () => {
    install(() => apiErrorResponse(500, 'internal_error'));
    const { user } = await openPage();
    await submitEmail(user, 'ada@example.com');
    const first = await screen.findByRole('alert');

    await user.click(screen.getByRole('button', { name: 'Send reset link' }));

    await waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
  });
});

describe('ForgotPasswordPage session', () => {
  it('renders without redirect for a signed-in presenter', async () => {
    install(ok, signedInAs('Ada'));
    const { router } = await openPage();

    expect(await screen.findByRole('button', { name: 'Ada' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/forgot-password');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Reset your password');
  });

  it('renders at once while /api/me is loading', () => {
    installFetch({ 'GET /api/me': () => new Promise<Response>(() => undefined) });
    renderApp('/forgot-password');

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Reset your password');
  });

  it('renders and works when /api/me fails', async () => {
    install(ok, () => apiErrorResponse(500, 'internal_error'));
    const { user } = await openPage();

    await submitEmail(user, 'ada@example.com');

    expect(await screen.findByText(SENT)).toBeVisible();
  });
});
