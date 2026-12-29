import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, type Mock } from 'vitest';
import {
  apiErrorResponse,
  bodiesSentTo,
  installFetch,
  jsonResponse,
  ok,
  pending,
  requestsTo,
  signedOut,
  type Handler,
} from '../test/fetchMock';
import { renderApp } from '../test/renderApp';
import { TOKEN } from '../test/workspaceFixtures';

const SIGN_UP = 'POST /api/auth/sign-up/email';
const OPTIONS = 'GET /api/sign-up-options';
const VALID_PASSWORD = 'correct horse battery';

let fetchMock: Mock<typeof fetch>;

const codeRequired =
  (required: boolean): Handler =>
  () =>
    jsonResponse(200, { codeRequired: required });

function install(signUpHandler: Handler, optionsHandler: Handler = codeRequired(false)) {
  fetchMock = installFetch({
    'GET /api/me': signedOut,
    [OPTIONS]: optionsHandler,
    [SIGN_UP]: signUpHandler,
  });
}

async function openSignUp() {
  const user = userEvent.setup();
  const rendered = renderApp('/signup');
  await screen.findByLabelText('Email');
  return { user, ...rendered };
}

async function fill(
  user: ReturnType<typeof userEvent.setup>,
  values: { email?: string; name?: string; password?: string },
) {
  if (values.email) await user.type(screen.getByLabelText('Email'), values.email);
  if (values.name) await user.type(screen.getByLabelText('Display name'), values.name);
  if (values.password) await user.type(screen.getByLabelText('Password'), values.password);
}

async function submit(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Create account' }));
}

const VALID = { email: ' Ada@Example.com ', name: '  Ada  ', password: VALID_PASSWORD };

beforeEach(() => {
  install(ok);
});

describe('SignUpPage layout', () => {
  it('has one h1, the title, and fields with the right types and autocomplete', async () => {
    await openSignUp();

    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(document.title).toBe('Create an account - Synapse');
    expect(screen.getByLabelText('Email')).toHaveAttribute('type', 'email');
    expect(screen.getByLabelText('Email')).toHaveAttribute('autocomplete', 'email');
    expect(screen.getByLabelText('Display name')).toHaveAttribute('autocomplete', 'nickname');
    expect(screen.getByLabelText('Password')).toHaveAttribute('autocomplete', 'new-password');
    expect(screen.getByText('Use 15 to 128 characters.')).toBeVisible();
  });

  it('keeps the header Sign in link', async () => {
    await openSignUp();

    expect(await screen.findByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/signin');
  });

  it('redirects a signed-in presenter away from the form', async () => {
    installFetch({
      'GET /api/me': () =>
        jsonResponse(200, {
          user: { id: 'u', email: 'a@b.co', displayName: 'Ada', emailVerified: true },
          sessionExpiresAt: '2030-01-01T00:00:00.000Z',
        }),
      'GET /api/workspaces': pending,
    });
    const { router } = renderApp('/signup');

    await waitFor(() => expect(router.state.location.pathname).toBe('/w'));
    expect(screen.queryByLabelText('Display name')).not.toBeInTheDocument();
    expect(router.state.historyAction).toBe('REPLACE');
  });
});

describe('SignUpPage client validation', () => {
  it('sends nothing, links every error with aria-describedby and focuses the first invalid field', async () => {
    const { user } = await openSignUp();

    await fill(user, { email: 'not-an-email', password: 'a'.repeat(14) });
    await submit(user);

    const email = screen.getByLabelText('Email');
    const name = screen.getByLabelText('Display name');
    const password = screen.getByLabelText('Password');
    expect(email).toHaveAccessibleDescription('Enter a valid email address.');
    expect(name).toHaveAccessibleDescription('Enter a display name.');
    expect(password).toHaveAccessibleDescription(
      expect.stringContaining('Password must be at least 15 characters.'),
    );
    for (const field of [email, name, password]) {
      expect(field).toHaveAttribute('aria-invalid', 'true');
    }
    expect(email).toHaveFocus();
    expect(requestsTo(fetchMock, SIGN_UP)).toBe(0);
  });

  it('announces repeated field errors by replacing the alert elements', async () => {
    const { user } = await openSignUp();
    await submit(user);
    const first = screen.getAllByRole('alert');

    await submit(user);

    const second = screen.getAllByRole('alert');
    expect(first.length).toBeGreaterThan(0);
    expect(second).toHaveLength(first.length);
    for (const element of second) expect(first).not.toContain(element);
  });

  it('focuses the name field when only the name and password are invalid', async () => {
    const { user } = await openSignUp();

    await fill(user, { email: 'ada@example.com' });
    await submit(user);

    expect(screen.getByLabelText('Display name')).toHaveFocus();
  });

  it('shows the email length message for an address over 254 characters', async () => {
    const { user } = await openSignUp();

    await user.click(screen.getByLabelText('Email'));
    await user.paste(`${'a'.repeat(250)}@example.com`);
    await submit(user);

    expect(screen.getByLabelText('Email')).toHaveAccessibleDescription(
      'Email must be at most 254 characters.',
    );
  });

  it.each([
    ['51 emoji', '😀'.repeat(51), 'Display name must be at most 50 characters.'],
    ['a control character', 'Ada\u0007', 'Display name cannot contain control characters.'],
    ['only spaces', '   ', 'Enter a display name.'],
  ])('rejects a display name with %s', async (_label, name, message) => {
    const { user } = await openSignUp();

    await user.click(screen.getByLabelText('Display name'));
    await user.paste(name);
    await submit(user);

    expect(screen.getByLabelText('Display name')).toHaveAccessibleDescription(message);
    expect(requestsTo(fetchMock, SIGN_UP)).toBe(0);
  });

  it('accepts a display name of 50 emoji', async () => {
    const { user } = await openSignUp();
    await fill(user, { email: 'ada@example.com', password: VALID_PASSWORD });
    await user.click(screen.getByLabelText('Display name'));
    await user.paste('😀'.repeat(50));

    await submit(user);

    await waitFor(() => expect(requestsTo(fetchMock, SIGN_UP)).toBe(1));
  });

  it('shows the length message for a password of 129 characters', async () => {
    const { user } = await openSignUp();
    await fill(user, { email: 'ada@example.com', name: 'Ada' });
    await user.click(screen.getByLabelText('Password'));
    await user.paste('a'.repeat(129));

    await submit(user);

    expect(screen.getByLabelText('Password')).toHaveAccessibleDescription(
      expect.stringContaining('Password must be at most 128 characters.'),
    );
  });

  it('clears an error once the value is corrected and submitted', async () => {
    const { user } = await openSignUp();
    await submit(user);
    expect(screen.getByLabelText('Email')).toHaveAttribute('aria-invalid', 'true');

    await fill(user, VALID);
    await submit(user);

    await waitFor(() => expect(requestsTo(fetchMock, SIGN_UP)).toBe(1));
    expect(screen.queryByLabelText('Email')).not.toHaveAttribute('aria-invalid');
  });
});

describe('SignUpPage submission', () => {
  it('sends the normalized values once and opens the check-email page with the address in state', async () => {
    const { user, router } = await openSignUp();

    await fill(user, VALID);
    await submit(user);

    await waitFor(() => expect(router.state.location.pathname).toBe('/signup/check-email'));
    expect(bodiesSentTo(fetchMock, SIGN_UP)).toEqual([
      {
        email: 'ada@example.com',
        name: 'Ada',
        password: VALID_PASSWORD,
        callbackURL: '/verify-email',
      },
    ]);
    expect(router.state.location.search).toBe('');
    expect(router.state.location.state).toEqual({ email: 'ada@example.com' });
    expect(await screen.findByLabelText('Email')).toHaveValue('ada@example.com');
  });

  it('sends one request for a double submit and shows a busy label', async () => {
    let release: (response: Response) => void = () => undefined;
    install(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    const { user } = await openSignUp();
    await fill(user, VALID);

    await submit(user);
    const busy = await screen.findByRole('button', { name: 'Creating account...' });
    await user.click(busy);

    expect(requestsTo(fetchMock, SIGN_UP)).toBe(1);
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(busy).not.toBeDisabled();
    expect(busy).toHaveFocus();
    release(jsonResponse(200, {}));
  });

  it.each([
    ['too_short', 'Password must be at least 15 characters.'],
    ['too_long', 'Password must be at most 128 characters.'],
    ['common', 'This password is too common or too close to your name or email. Choose another.'],
    ['breached', 'This password appeared in a data breach. Choose another.'],
    ['other', 'Choose a different password.'],
  ])('maps the password_rejected reason %s onto the password field', async (reason, message) => {
    install(() =>
      apiErrorResponse(400, 'password_rejected', [{ path: 'password', message: reason }]),
    );
    const { user } = await openSignUp();
    await fill(user, VALID);

    await submit(user);

    await waitFor(() =>
      expect(screen.getByLabelText('Password')).toHaveAccessibleDescription(
        expect.stringContaining(message),
      ),
    );
    expect(screen.getByLabelText('Password')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Password')).toHaveFocus();
  });

  it('shows the neutral password message when password_rejected has no details', async () => {
    install(() => apiErrorResponse(400, 'password_rejected'));
    const { user } = await openSignUp();
    await fill(user, VALID);

    await submit(user);

    expect(await screen.findByText('Choose a different password.')).toBeVisible();
  });

  it('maps validation_failed details onto each named field', async () => {
    install(() =>
      apiErrorResponse(400, 'validation_failed', [
        { path: 'email', message: 'x' },
        { path: 'name', message: 'x' },
        { path: 'password', message: 'x' },
      ]),
    );
    const { user } = await openSignUp();
    await fill(user, VALID);

    await submit(user);

    await waitFor(() =>
      expect(screen.getByLabelText('Display name')).toHaveAccessibleDescription(
        'Enter a display name.',
      ),
    );
    expect(screen.getByLabelText('Email')).toHaveAccessibleDescription(
      'Enter a valid email address.',
    );
    expect(screen.getByLabelText('Password')).toHaveAccessibleDescription(
      expect.stringContaining('Enter a valid password.'),
    );
    expect(screen.getByLabelText('Email')).toHaveFocus();
  });

  it.each([
    ['empty details', []],
    ['an unknown field', [{ path: 'callbackURL', message: 'x' }]],
  ])('shows a form-level message for validation_failed with %s', async (_label, details) => {
    install(() => apiErrorResponse(400, 'validation_failed', details));
    const { user } = await openSignUp();
    await fill(user, VALID);

    await submit(user);

    expect(await screen.findByRole('alert')).toHaveTextContent('Check your details and try again.');
    expect(screen.getByLabelText('Email')).not.toHaveAttribute('aria-invalid');
  });

  it('shows the rate limit message for 429 and keeps the values', async () => {
    install(() => apiErrorResponse(429, 'rate_limited'));
    const { user } = await openSignUp();
    await fill(user, VALID);

    await submit(user);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many attempts. Try again later.',
    );
    expect(screen.getByLabelText('Display name')).toHaveValue('  Ada  ');
    expect(screen.getByLabelText('Password')).toHaveValue(VALID_PASSWORD);
  });

  it.each([
    ['a 500', () => apiErrorResponse(500, 'internal_error')],
    ['a forbidden origin', () => apiErrorResponse(403, 'origin_rejected')],
    [
      'a network failure',
      () => {
        throw new TypeError('network');
      },
    ],
  ])('shows the generic message for %s and ends the busy state', async (_label, handler) => {
    install(handler);
    const { user } = await openSignUp();
    await fill(user, VALID);

    await submit(user);

    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong. Try again.');
    expect(screen.getByRole('button', { name: 'Create account' })).not.toHaveAttribute('aria-busy');
    expect(screen.queryByText('Server text')).not.toBeInTheDocument();
  });

  it('allows a new request after a failure', async () => {
    let attempts = 0;
    install(() =>
      attempts++ === 0 ? apiErrorResponse(500, 'internal_error') : jsonResponse(200, {}),
    );
    const { user, router } = await openSignUp();
    await fill(user, VALID);

    await submit(user);
    await screen.findByRole('alert');
    await submit(user);

    await waitFor(() => expect(router.state.location.pathname).toBe('/signup/check-email'));
    expect(requestsTo(fetchMock, SIGN_UP)).toBe(2);
  });
});

const nextQuery = (next: string) => `?next=${encodeURIComponent(next)}`;

const CODE = 'Sign-up code';
const HINT = 'The host of this site gives out this code.';
const EMPTY = 'Enter the sign-up code.';
const TOO_LONG = 'Sign-up code must be at most 100 characters.';
const REFUSED = 'A valid sign-up code is needed. Check the code and try again.';

const refuse: Handler = () => apiErrorResponse(403, 'sign_up_code_invalid');

async function openInvited() {
  const user = userEvent.setup();
  renderApp({ pathname: '/signup', search: nextQuery(`/invite/${TOKEN}`) });
  await screen.findByLabelText('Email');
  return { user };
}

/** The options request is made and its answer has been taken in. */
async function optionsSettled() {
  await waitFor(() => expect(requestsTo(fetchMock, OPTIONS)).toBe(1));
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

async function paste(user: ReturnType<typeof userEvent.setup>, label: string, value: string) {
  await user.click(screen.getByLabelText(label));
  await user.paste(value);
}

describe('SignUpPage with a required sign-up code', () => {
  beforeEach(() => {
    install(ok, codeRequired(true));
  });

  it('shows a required field with a linked hint after the password', async () => {
    await openSignUp();

    const code = await screen.findByLabelText(CODE);
    expect(code).toBeRequired();
    expect(code).toHaveAccessibleDescription(HINT);
    expect(code).toHaveAttribute('type', 'text');
    expect(code).toHaveAttribute('autocomplete', 'off');
    expect(code).toHaveAttribute('autocapitalize', 'none');
    expect(code).toHaveAttribute('spellcheck', 'false');
    expect(
      screen.getByLabelText('Password').compareDocumentPosition(code) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it.each([
    ['an empty', ''],
    ['a blank', '   '],
  ])('sends nothing for %s code and focuses the field', async (_label, value) => {
    const { user } = await openSignUp();
    await screen.findByLabelText(CODE);
    await fill(user, VALID);
    if (value) await paste(user, CODE, value);

    await submit(user);

    expect(screen.getByLabelText(CODE)).toHaveAccessibleDescription(`${EMPTY} ${HINT}`);
    expect(screen.getByLabelText(CODE)).toHaveFocus();
    expect(requestsTo(fetchMock, SIGN_UP)).toBe(0);
  });

  it('leaves the focus on an earlier invalid field', async () => {
    const { user } = await openSignUp();
    await screen.findByLabelText(CODE);

    await submit(user);

    expect(screen.getByLabelText('Email')).toHaveFocus();
    expect(screen.getByLabelText(CODE)).toHaveAttribute('aria-invalid', 'true');
  });

  it('sends nothing for a code of 101 characters', async () => {
    const { user } = await openSignUp();
    await screen.findByLabelText(CODE);
    await fill(user, VALID);
    await paste(user, CODE, 'x'.repeat(101));

    await submit(user);

    expect(screen.getByLabelText(CODE)).toHaveAccessibleDescription(`${TOO_LONG} ${HINT}`);
    expect(requestsTo(fetchMock, SIGN_UP)).toBe(0);
  });

  it('sends a code of 100 characters without the spaces around it', async () => {
    const { user } = await openSignUp();
    await screen.findByLabelText(CODE);
    await fill(user, VALID);
    await paste(user, CODE, `  ${'x'.repeat(100)}  `);

    await submit(user);

    await waitFor(() =>
      expect(bodiesSentTo(fetchMock, SIGN_UP)).toEqual([
        expect.objectContaining({ signUpCode: 'x'.repeat(100) }),
      ]),
    );
  });

  it('shows a refusal at the field, keeps the input and announces each new one', async () => {
    install(refuse, codeRequired(true));
    const { user } = await openSignUp();
    await screen.findByLabelText(CODE);
    await fill(user, VALID);
    await paste(user, CODE, 'wrong-code-123');

    await submit(user);
    const first = await screen.findByRole('alert');

    const code = screen.getByLabelText(CODE);
    expect(first).toHaveTextContent(REFUSED);
    expect(code).toHaveAttribute('aria-invalid', 'true');
    expect(code).toHaveAccessibleDescription(`${REFUSED} ${HINT}`);
    expect(code).toHaveFocus();
    expect(code).toHaveValue('wrong-code-123');
    expect(screen.getByLabelText('Email')).toHaveValue('Ada@Example.com');
    expect(screen.getByLabelText('Display name')).toHaveValue('  Ada  ');
    expect(screen.getByLabelText('Password')).toHaveValue(VALID_PASSWORD);

    await submit(user);

    await waitFor(() => expect(requestsTo(fetchMock, SIGN_UP)).toBe(2));
    await waitFor(() => expect(screen.getByRole('alert')).not.toBe(first));
    expect(screen.getByLabelText(CODE)).toHaveFocus();
  });

  it('shows the 429 message without marking a field and keeps the code', async () => {
    install(() => apiErrorResponse(429, 'rate_limited'), codeRequired(true));
    const { user } = await openSignUp();
    await screen.findByLabelText(CODE);
    await fill(user, VALID);
    await paste(user, CODE, 'example-code-123');

    await submit(user);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many attempts. Try again later.',
    );
    expect(screen.getByLabelText(CODE)).toHaveValue('example-code-123');
    expect(screen.getByLabelText(CODE)).not.toHaveAttribute('aria-invalid');
  });

  it('maps a validation_failed detail for the code onto the field', async () => {
    install(
      () => apiErrorResponse(400, 'validation_failed', [{ path: 'signUpCode', message: 'x' }]),
      codeRequired(true),
    );
    const { user } = await openSignUp();
    await screen.findByLabelText(CODE);
    await fill(user, VALID);
    await paste(user, CODE, 'example-code-123');

    await submit(user);

    await waitFor(() =>
      expect(screen.getByLabelText(CODE)).toHaveAccessibleDescription(`${TOO_LONG} ${HINT}`),
    );
  });
});

describe('SignUpPage with a sign-up code and an invitation', () => {
  it('hides the field and sends no code', async () => {
    install(ok, codeRequired(true));
    const { user } = await openInvited();
    await optionsSettled();
    await fill(user, VALID);

    expect(screen.queryByLabelText(CODE)).not.toBeInTheDocument();
    await submit(user);

    await waitFor(() => expect(requestsTo(fetchMock, SIGN_UP)).toBe(1));
    expect(bodiesSentTo(fetchMock, SIGN_UP)[0]).not.toHaveProperty('signUpCode');
  });

  it.each([
    ['true', codeRequired(true)],
    ['failed', () => apiErrorResponse(500, 'internal_error')],
  ])(
    'shows an optional, focused field after a refusal when the options answer is %s',
    async (_label, options) => {
      install(refuse, options);
      const { user } = await openInvited();
      await fill(user, VALID);

      await submit(user);

      const code = await screen.findByLabelText(CODE);
      expect(code).toHaveFocus();
      expect(code).toHaveAttribute('aria-invalid', 'true');
      expect(code).not.toBeRequired();
      expect(code).not.toHaveAttribute('aria-required');

      await paste(user, CODE, 'example-code-123');
      await submit(user);

      await waitFor(() => expect(requestsTo(fetchMock, SIGN_UP)).toBe(2));
      expect(bodiesSentTo(fetchMock, SIGN_UP)[1]).toHaveProperty('signUpCode', 'example-code-123');

      // The field is optional here: emptied again, it sends no code.
      await user.clear(screen.getByLabelText(CODE));
      await user.click(await screen.findByRole('button', { name: 'Create account' }));

      await waitFor(() => expect(requestsTo(fetchMock, SIGN_UP)).toBe(3));
      expect(bodiesSentTo(fetchMock, SIGN_UP)[2]).not.toHaveProperty('signUpCode');
    },
  );

  it('blocks a code of 101 characters in the optional field', async () => {
    install(refuse, codeRequired(true));
    const { user } = await openInvited();
    await fill(user, VALID);
    await submit(user);
    await screen.findByLabelText(CODE);
    await paste(user, CODE, 'x'.repeat(101));

    await submit(user);

    expect(screen.getByLabelText(CODE)).toHaveAccessibleDescription(`${TOO_LONG} ${HINT}`);
    expect(requestsTo(fetchMock, SIGN_UP)).toBe(1);
  });
});

describe('SignUpPage without a usable options answer', () => {
  it.each([
    ['says no code', codeRequired(false)],
    ['is pending', pending],
    ['is an error status', () => apiErrorResponse(500, 'internal_error')],
    ['has an unexpected body', () => jsonResponse(200, { codeRequired: 'yes' })],
    [
      'fails on the network',
      () => {
        throw new TypeError('network');
      },
    ],
  ])('submits without a code field or an error when it %s', async (_label, options) => {
    install(ok, options);
    const { user, router } = await openSignUp();
    await optionsSettled();

    expect(screen.queryByLabelText(CODE)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await fill(user, VALID);
    await submit(user);

    await waitFor(() => expect(router.state.location.pathname).toBe('/signup/check-email'));
    expect(bodiesSentTo(fetchMock, SIGN_UP)[0]).not.toHaveProperty('signUpCode');
  });

  it.each([
    ['says no code', codeRequired(false)],
    ['is pending', pending],
  ])(
    'adds a required, focused field on a refusal that stays when it %s',
    async (_label, options) => {
      let attempts = 0;
      install(
        () => (attempts++ === 0 ? refuse(undefined) : apiErrorResponse(500, 'internal_error')),
        options,
      );
      const { user } = await openSignUp();
      await fill(user, VALID);

      await submit(user);

      const code = await screen.findByLabelText(CODE);
      expect(code).toHaveFocus();
      expect(code).toBeRequired();
      expect(screen.getByRole('alert')).toHaveTextContent(REFUSED);

      await submit(user);
      expect(screen.getByLabelText(CODE)).toHaveAccessibleDescription(`${EMPTY} ${HINT}`);
      expect(requestsTo(fetchMock, SIGN_UP)).toBe(1);

      await paste(user, CODE, 'example-code-123');
      await submit(user);

      expect(await screen.findByText('Something went wrong. Try again.')).toBeVisible();
      expect(bodiesSentTo(fetchMock, SIGN_UP)[1]).toHaveProperty('signUpCode', 'example-code-123');
      expect(screen.getByLabelText(CODE)).toHaveValue('example-code-123');
    },
  );

  it('adds the field on a late answer without moving the focus or clearing the input', async () => {
    let answer: (response: Response) => void = () => undefined;
    install(
      ok,
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    const { user } = await openSignUp();
    await fill(user, { name: 'Ada' });
    expect(screen.queryByLabelText(CODE)).not.toBeInTheDocument();

    answer(jsonResponse(200, { codeRequired: true }));

    expect(await screen.findByLabelText(CODE)).toBeRequired();
    expect(screen.getByLabelText('Display name')).toHaveFocus();
    expect(screen.getByLabelText('Display name')).toHaveValue('Ada');
  });
});

describe('SignUpPage with next (AC-13, AC-18)', () => {
  it('prefills the invited email from navigation state and keeps it editable', async () => {
    const rendered = renderApp({
      pathname: '/signup',
      search: nextQuery(`/invite/${TOKEN}`),
      state: { email: 'invited@example.com' },
    });
    const user = userEvent.setup();
    await screen.findByLabelText('Email');

    expect(screen.getByLabelText('Email')).toHaveValue('invited@example.com');
    await user.type(screen.getByLabelText('Email'), 'x');
    expect(screen.getByLabelText('Email')).toHaveValue('invited@example.comx');
    expect(rendered.router.state.location.search).toBe(nextQuery(`/invite/${TOKEN}`));
  });

  it('sends the invitation callback built by the shared builder and hands next to check-email', async () => {
    const user = userEvent.setup();
    const { router } = renderApp({ pathname: '/signup', search: nextQuery(`/invite/${TOKEN}`) });
    await screen.findByLabelText('Email');

    await fill(user, VALID);
    await submit(user);

    await waitFor(() => expect(router.state.location.pathname).toBe('/signup/check-email'));
    expect(bodiesSentTo(fetchMock, SIGN_UP)).toEqual([
      {
        email: 'ada@example.com',
        name: 'Ada',
        password: VALID_PASSWORD,
        callbackURL: `/verify-email?next=%2Finvite%2F${TOKEN}`,
      },
    ]);
    expect(router.state.location.state).toEqual({
      email: 'ada@example.com',
      next: `/invite/${TOKEN}`,
    });
  });

  it.each([
    ['another origin', 'https://evil.example/x'],
    ['a protocol-relative URL', '//evil.example'],
    ['a backslash', '/\\evil.example'],
    ['a script URL', 'javascript:alert(1)'],
    ['an auth page', '/signin'],
    ['over 2048 characters', `/${'a'.repeat(2048)}`],
  ])('sends the plain callback and no next to check-email for %s', async (_label, next) => {
    const user = userEvent.setup();
    const { router } = renderApp({ pathname: '/signup', search: nextQuery(next) });
    await screen.findByLabelText('Email');

    await fill(user, VALID);
    await submit(user);

    await waitFor(() => expect(router.state.location.pathname).toBe('/signup/check-email'));
    expect(bodiesSentTo(fetchMock, SIGN_UP)).toEqual([
      expect.objectContaining({ callbackURL: '/verify-email' }),
    ]);
    expect(router.state.location.state).toEqual({ email: 'ada@example.com' });
  });

  it.each([
    ['a query on the invitation', `/invite/${TOKEN}?x=1`],
    ['a hash on the invitation', `/invite/${TOKEN}#x`],
    ['a 42-character token', `/invite/${'T'.repeat(42)}`],
    ['a 44-character token', `/invite/${'T'.repeat(44)}`],
    ['another safe path', '/account'],
  ])('sends the plain callback for %s', async (_label, next) => {
    const user = userEvent.setup();
    const { router } = renderApp({ pathname: '/signup', search: nextQuery(next) });
    await screen.findByLabelText('Email');

    await fill(user, VALID);
    await submit(user);

    await waitFor(() => expect(router.state.location.pathname).toBe('/signup/check-email'));
    expect(bodiesSentTo(fetchMock, SIGN_UP)).toEqual([
      expect.objectContaining({ callbackURL: '/verify-email' }),
    ]);
  });

  it('sends a signed-in visitor of /signup to the invitation', async () => {
    installFetch({
      'GET /api/me': () =>
        jsonResponse(200, {
          user: { id: 'u', email: 'a@example.com', displayName: 'A', emailVerified: true },
          sessionExpiresAt: '2030-01-01T00:00:00.000Z',
        }),
      [`GET /api/invitations/${TOKEN}`]: pending,
    });
    const { router } = renderApp({ pathname: '/signup', search: nextQuery(`/invite/${TOKEN}`) });

    await waitFor(() => expect(router.state.location.pathname).toBe(`/invite/${TOKEN}`));
    expect(router.state.historyAction).toBe('REPLACE');
  });
});
