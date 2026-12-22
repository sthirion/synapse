import { act, screen, waitFor, within } from '@testing-library/react';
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

const ME = 'GET /api/me';
const UPDATE = 'POST /api/auth/update-user';
const CHANGE_PASSWORD = 'POST /api/auth/change-password';
const CHANGE_EMAIL = 'POST /api/auth/change-email';
const DELETE = 'POST /api/auth/delete-user';
const CHECK = 'GET /api/me/deletion-check';
const SIGN_IN = 'POST /api/auth/sign-in/email';

const CURRENT = 'old password 123';
const NEW_PASSWORD = 'a brand new passphrase';
const GENERIC = 'Something went wrong. Try again.';
const RATE_LIMITED = 'Too many attempts. Wait a minute and try again.';
const CHECK_DETAILS = 'Check your details and try again.';

type User = ReturnType<typeof userEvent.setup>;

let fetchMock: Mock<typeof fetch>;

const emptyCheck: Handler = () => jsonResponse(200, { blocking: [], deletedWithAccount: [] });

function install(handlers: Readonly<Record<string, Handler>> = {}, me: Handler = signedInAs()) {
  fetchMock = installFetch({ [ME]: me, [CHECK]: emptyCheck, ...handlers });
}

async function openAccount(path = '/account') {
  const user = userEvent.setup();
  const rendered = renderApp(path);
  await screen.findByRole('heading', { level: 1, name: 'Account' });
  return { user, ...rendered };
}

function deferred() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const networkFailure: Handler = () => {
  throw new TypeError('Failed to fetch');
};

function region(name: string) {
  return screen.getByRole('region', { name });
}

async function paste(user: User, field: HTMLElement, value: string) {
  await user.click(field);
  await user.clear(field);
  if (value !== '') await user.paste(value);
}

async function saveName(user: User, value: string) {
  await paste(user, screen.getByRole('textbox', { name: 'Display name' }), value);
  await user.click(screen.getByRole('button', { name: 'Save display name' }));
}

async function changePassword(user: User, current = CURRENT, next = NEW_PASSWORD) {
  await paste(user, screen.getByLabelText('Current password'), current);
  await paste(user, screen.getByLabelText('New password'), next);
  await user.click(screen.getByRole('button', { name: 'Change password' }));
}

async function changeEmail(user: User, value: string) {
  await paste(user, screen.getByLabelText('New email'), value);
  await user.click(screen.getByRole('button', { name: 'Change email' }));
}

async function openDeleteDialog(user: User) {
  await user.click(screen.getByRole('button', { name: 'Delete account' }));
  const dialog = screen.getByRole<HTMLDialogElement>('dialog', { name: 'Delete your account?' });
  await waitFor(() =>
    expect(within(dialog).getByRole('button', { name: 'Delete my account' })).toBeEnabled(),
  );
  return dialog;
}

async function confirmDelete(user: User, password = CURRENT) {
  const dialog = await openDeleteDialog(user);
  await paste(user, within(dialog).getByLabelText('Password'), password);
  await user.click(within(dialog).getByRole('button', { name: 'Delete my account' }));
  return dialog;
}

beforeEach(() => {
  install({ [UPDATE]: ok, [CHANGE_PASSWORD]: ok, [CHANGE_EMAIL]: ok, [DELETE]: ok });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('AccountPage shell', () => {
  it('shows one h1, the title and four sections in order', async () => {
    await openAccount();

    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(document.title).toBe('Account - Synapse');
    const headings = screen.getAllByRole('heading', { level: 2 }).map((node) => node.textContent);
    expect(headings).toEqual(['Display name', 'Password', 'Email address', 'Delete account']);
  });

  it('fills the display name and the current email and leaves password and new email empty', async () => {
    await openAccount();

    expect(screen.getByRole('textbox', { name: 'Display name' })).toHaveValue('Ada');
    expect(screen.getByText('Current email: ada@example.com')).toBeVisible();
    expect(screen.getByLabelText('Current password')).toHaveValue('');
    expect(screen.getByLabelText('New password')).toHaveValue('');
    expect(screen.getByLabelText('New email')).toHaveValue('');
  });

  it('shows the session loading state and no section while /api/me is pending', () => {
    install({}, () => new Promise<Response>(() => undefined));
    renderApp('/account');

    expect(screen.getByRole('status')).toHaveTextContent('Loading...');
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });

  it('shows the session error with a retry and no section when /api/me fails', async () => {
    install({}, () => apiErrorResponse(500, 'internal_error'));
    renderApp('/account');

    expect(await screen.findByRole('button', { name: 'Try again' })).toBeVisible();
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });

  it('keeps a 50 code point name in the field', async () => {
    const long = 'é'.repeat(50);
    install({}, signedInAs(long));
    await openAccount();

    expect(screen.getByRole('textbox', { name: 'Display name' })).toHaveValue(long);
  });
});

describe('AccountPage visitor', () => {
  it('replaces /account with the sign-in page and sends no account request', async () => {
    install({}, signedOut);
    const { router } = renderApp('/account');

    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
    expect(router.state.location.pathname + router.state.location.search).toBe(
      '/signin?next=%2Faccount',
    );
    expect(router.state.historyAction).toBe('REPLACE');
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
    expect(requestsBesidesSession(fetchMock)).toEqual([]);
  });

  it('returns to /account after signing in', async () => {
    let signedIn = false;
    install(
      {
        [SIGN_IN]: () => {
          signedIn = true;
          return ok(undefined);
        },
      },
      () =>
        signedIn ? jsonResponse(200, meResponseBody()) : apiErrorResponse(401, 'unauthenticated'),
    );
    const user = userEvent.setup();
    const { router } = renderApp('/account');
    await paste(user, await screen.findByLabelText('Email'), 'ada@example.com');
    await paste(user, screen.getByLabelText('Password'), CURRENT);

    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Account' })).toBeVisible();
    expect(router.state.location.pathname).toBe('/account');
  });
});

describe('Display name section', () => {
  it.each([
    ['empty', '', 'Enter a display name.'],
    ['whitespace only', '   ', 'Enter a display name.'],
    ['51 code points', '😀'.repeat(51), 'Display name must be at most 50 characters.'],
    ['a control character', 'Ada\u0007', 'Display name cannot contain control characters.'],
  ])('refuses %s without a request', async (_label, value, message) => {
    const { user } = await openAccount();

    await saveName(user, value);

    const field = screen.getByRole('textbox', { name: 'Display name' });
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveAccessibleDescription(message);
    expect(field).toHaveFocus();
    expect(requestsTo(fetchMock, UPDATE)).toBe(0);
  });

  it('accepts 50 code points', async () => {
    const { user } = await openAccount();

    await saveName(user, '😀'.repeat(50));

    expect(await screen.findByText('Your display name has been saved.')).toBeVisible();
    expect(requestsTo(fetchMock, UPDATE)).toBe(1);
  });

  it('sends the trimmed name and shows it with a status', async () => {
    const { user } = await openAccount();

    await saveName(user, '  Grace  ');

    expect(bodiesSentTo(fetchMock, UPDATE)).toEqual([{ name: 'Grace' }]);
    expect(await within(region('Display name')).findByRole('status')).toHaveTextContent(
      'Your display name has been saved.',
    );
    expect(screen.getByRole('textbox', { name: 'Display name' })).toHaveValue('Grace');
  });

  it('updates the header from the session cache before any refetch answers', async () => {
    let meCalls = 0;
    install({ [UPDATE]: ok }, () => {
      meCalls += 1;
      return meCalls === 1
        ? jsonResponse(200, meResponseBody('Ada'))
        : new Promise<Response>(() => undefined);
    });
    const { user } = await openAccount();

    await saveName(user, 'Grace');

    expect(await screen.findByRole('button', { name: 'Grace' })).toBeVisible();
    expect(screen.queryByText('Loading...')).not.toBeInTheDocument();
    await waitFor(() => expect(meCalls).toBe(2));
  });

  it('empties the status on a new submit, including one that fails validation', async () => {
    const { user } = await openAccount();
    await saveName(user, 'Grace');
    await screen.findByText('Your display name has been saved.');

    await saveName(user, '');

    expect(screen.queryByText('Your display name has been saved.')).not.toBeInTheDocument();
  });

  it('shows the field message for validation_failed naming name', async () => {
    install({
      [UPDATE]: () => apiErrorResponse(400, 'validation_failed', [{ path: 'name', message: 'x' }]),
    });
    const { user } = await openAccount();

    await saveName(user, 'Grace');

    expect(
      await screen.findByRole('textbox', { name: 'Display name' }),
    ).toHaveAccessibleDescription('Enter a valid display name.');
  });

  it.each([
    [
      'validation_failed without a known field',
      () => apiErrorResponse(400, 'validation_failed', [{ path: 'other', message: 'x' }]),
      CHECK_DETAILS,
    ],
    [
      'validation_failed without details',
      () => apiErrorResponse(400, 'validation_failed'),
      CHECK_DETAILS,
    ],
    ['429', () => apiErrorResponse(429, 'rate_limited'), RATE_LIMITED],
    ['403 origin_rejected', () => apiErrorResponse(403, 'origin_rejected'), GENERIC],
    ['500', () => apiErrorResponse(500, 'internal_error'), GENERIC],
    ['a network failure', networkFailure, GENERIC],
  ])(
    'shows an alert for %s and keeps the header and the typed value',
    async (_label, handler, message) => {
      install({ [UPDATE]: handler });
      const { user } = await openAccount();

      await saveName(user, 'Grace');

      expect(await within(region('Display name')).findByRole('alert')).toHaveTextContent(message);
      expect(screen.getByRole('button', { name: 'Ada' })).toBeVisible();
      expect(screen.getByRole('textbox', { name: 'Display name' })).toHaveValue('Grace');
      expect(screen.queryByText('Your display name has been saved.')).not.toBeInTheDocument();
    },
  );

  it('replaces the alert on every failed submit so it is announced again', async () => {
    install({ [UPDATE]: () => apiErrorResponse(500, 'internal_error') });
    const { user } = await openAccount();
    await saveName(user, 'Grace');
    const first = await within(region('Display name')).findByRole('alert');

    await user.click(screen.getByRole('button', { name: 'Save display name' }));

    await waitFor(() => expect(within(region('Display name')).getByRole('alert')).not.toBe(first));
  });

  it('sends one request for a double submit and keeps focus on the busy button', async () => {
    const pending = deferred();
    install({ [UPDATE]: () => pending.promise });
    const { user } = await openAccount();
    await paste(user, screen.getByRole('textbox', { name: 'Display name' }), 'Grace');
    const button = screen.getByRole('button', { name: 'Save display name' });

    await user.click(button);
    await user.click(button);

    expect(requestsTo(fetchMock, UPDATE)).toBe(1);
    const busy = screen.getByRole('button', { name: 'Saving...' });
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(busy).toHaveFocus();
    await act(async () => pending.resolve(jsonResponse(200, {})));
  });

  it('leaves the other sections untouched when the name save succeeds and the session refetches', async () => {
    let meCalls = 0;
    install(
      {
        [UPDATE]: ok,
        [CHANGE_EMAIL]: ok,
        [CHANGE_PASSWORD]: () => apiErrorResponse(500, 'internal_error'),
      },
      () => {
        meCalls += 1;
        return jsonResponse(200, meResponseBody(meCalls === 1 ? 'Ada' : 'Grace'));
      },
    );
    const { user } = await openAccount();
    await changeEmail(user, 'first@example.com');
    await waitFor(() =>
      expect(within(region('Email address')).getByRole('status')).toHaveTextContent(
        /We sent a link/,
      ),
    );
    await changePassword(user);
    await within(region('Password')).findByRole('alert');
    await paste(user, screen.getByLabelText('New email'), 'second@example.com');

    await saveName(user, 'Grace');
    await screen.findByText('Your display name has been saved.');
    await waitFor(() => expect(requestsTo(fetchMock, ME)).toBe(2));

    expect(screen.getByLabelText('New email')).toHaveValue('second@example.com');
    expect(screen.getByLabelText('Current password')).toHaveValue(CURRENT);
    expect(screen.getByLabelText('New password')).toHaveValue(NEW_PASSWORD);
    expect(within(region('Email address')).getByRole('status')).toHaveTextContent(
      'We sent a link to your current email address.',
    );
    expect(within(region('Password')).getByRole('alert')).toHaveTextContent(GENERIC);
  });

  it('leaves the other sections untouched when the name save fails', async () => {
    install({ [UPDATE]: () => apiErrorResponse(500, 'internal_error') });
    const { user } = await openAccount();
    await paste(user, screen.getByLabelText('New email'), 'new@example.com');

    await saveName(user, 'Grace');
    await within(region('Display name')).findByRole('alert');

    expect(screen.getByLabelText('New email')).toHaveValue('new@example.com');
    expect(within(region('Email address')).queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('Password section', () => {
  it('shows a current and a new field, the sessions note and the submit button', async () => {
    await openAccount();

    const current = screen.getByLabelText('Current password');
    expect(current).toHaveAttribute('name', 'currentPassword');
    expect(current).toHaveAttribute('autocomplete', 'current-password');
    const next = screen.getByLabelText('New password');
    expect(next).toHaveAttribute('name', 'newPassword');
    expect(next).toHaveAttribute('autocomplete', 'new-password');
    expect(next).toHaveAccessibleDescription('Use 15 to 128 characters. 0 characters');
    expect(
      within(region('Password')).getByText(
        'Changing your password signs you out on your other devices.',
      ),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Change password' })).toBeVisible();
  });

  it('sends exactly the passwords and revokeOtherSessions true', async () => {
    const { user } = await openAccount();

    await changePassword(user);

    expect(bodiesSentTo(fetchMock, CHANGE_PASSWORD)).toEqual([
      { currentPassword: CURRENT, newPassword: NEW_PASSWORD, revokeOtherSessions: true },
    ]);
  });

  it('clears both fields, shows the status and keeps the presenter on /account', async () => {
    const { user, router } = await openAccount();

    await changePassword(user);

    expect(await within(region('Password')).findByRole('status')).toHaveTextContent(
      'Your password has been changed. Other devices have been signed out.',
    );
    expect(screen.getByLabelText('Current password')).toHaveValue('');
    expect(screen.getByLabelText('New password')).toHaveValue('');
    expect(router.state.location.pathname).toBe('/account');
    expect(screen.getByRole('button', { name: 'Ada' })).toBeVisible();
  });

  it('refuses an empty current password and a short new password, focusing the current one', async () => {
    const { user } = await openAccount();

    await changePassword(user, '', 'x'.repeat(14));

    expect(screen.getByLabelText('Current password')).toHaveAccessibleDescription(
      'Enter your password.',
    );
    expect(screen.getByLabelText('New password')).toHaveAccessibleDescription(
      'Use 15 to 128 characters. 14 characters Password must be at least 15 characters.',
    );
    expect(screen.getByLabelText('Current password')).toHaveFocus();
    expect(requestsTo(fetchMock, CHANGE_PASSWORD)).toBe(0);
  });

  it.each([
    [14, false],
    [15, true],
    [128, true],
    [129, false],
  ])('treats a new password of %i characters as accepted: %s', async (length, accepted) => {
    const { user } = await openAccount();

    await changePassword(user, CURRENT, 'p'.repeat(length));

    expect(requestsTo(fetchMock, CHANGE_PASSWORD)).toBe(accepted ? 1 : 0);
  });

  it('sends spaces unchanged and never trims', async () => {
    const { user } = await openAccount();

    await changePassword(user, ' old ', ' '.repeat(15));

    expect(bodiesSentTo(fetchMock, CHANGE_PASSWORD)).toEqual([
      { currentPassword: ' old ', newPassword: ' '.repeat(15), revokeOtherSessions: true },
    ]);
  });

  it('shows a wrong current password on its field, clears it and focuses it', async () => {
    install({ [CHANGE_PASSWORD]: () => apiErrorResponse(400, 'invalid_current_password') });
    const { user } = await openAccount();

    await changePassword(user);

    const current = screen.getByLabelText('Current password');
    await waitFor(() => expect(current).toHaveAttribute('aria-invalid', 'true'));
    expect(current).toHaveAccessibleDescription('The password is incorrect.');
    expect(current).toHaveValue('');
    expect(current).toHaveFocus();
    expect(screen.getByLabelText('New password')).toHaveValue(NEW_PASSWORD);
  });

  it.each([
    ['too_short', 'Password must be at least 15 characters.'],
    ['too_long', 'Password must be at most 128 characters.'],
    ['common', 'This password is too common or too close to your name or email. Choose another.'],
    ['breached', 'This password appeared in a data breach. Choose another.'],
    ['mystery', 'Choose a different password.'],
  ])('maps the rejection reason %s onto the new password field', async (reason, message) => {
    install({
      [CHANGE_PASSWORD]: () =>
        apiErrorResponse(400, 'password_rejected', [{ path: 'newPassword', message: reason }]),
    });
    const { user } = await openAccount();

    await changePassword(user);

    const next = screen.getByLabelText('New password');
    await waitFor(() => expect(next).toHaveAttribute('aria-invalid', 'true'));
    expect(next).toHaveAccessibleDescription(expect.stringContaining(message));
    expect(next).toHaveFocus();
    expect(next).toHaveValue(NEW_PASSWORD);
    expect(screen.getByLabelText('Current password')).toHaveValue(CURRENT);
  });

  it('shows the neutral rejection message when the server names no reason', async () => {
    install({ [CHANGE_PASSWORD]: () => apiErrorResponse(400, 'password_rejected') });
    const { user } = await openAccount();

    await changePassword(user);

    expect(await screen.findByText('Choose a different password.')).toBeVisible();
  });

  it.each(['currentPassword', 'newPassword'])(
    'shows "Enter a valid password." for validation_failed naming %s',
    async (path) => {
      install({
        [CHANGE_PASSWORD]: () =>
          apiErrorResponse(400, 'validation_failed', [{ path, message: 'x' }]),
      });
      const { user } = await openAccount();

      await changePassword(user);

      expect(await screen.findByText('Enter a valid password.')).toBeVisible();
    },
  );

  it.each([
    [
      'validation_failed without a known field',
      () => apiErrorResponse(400, 'validation_failed'),
      CHECK_DETAILS,
    ],
    ['429', () => apiErrorResponse(429, 'rate_limited'), RATE_LIMITED],
    ['403 origin_rejected', () => apiErrorResponse(403, 'origin_rejected'), GENERIC],
    ['500', () => apiErrorResponse(500, 'internal_error'), GENERIC],
    ['a network failure', networkFailure, GENERIC],
  ])('shows an alert for %s and keeps both values', async (_label, handler, message) => {
    install({ [CHANGE_PASSWORD]: handler });
    const { user } = await openAccount();

    await changePassword(user);

    expect(await within(region('Password')).findByRole('alert')).toHaveTextContent(message);
    expect(screen.getByLabelText('Current password')).toHaveValue(CURRENT);
    expect(screen.getByLabelText('New password')).toHaveValue(NEW_PASSWORD);
  });

  it('empties the status on a new submit, including one that fails validation', async () => {
    const { user } = await openAccount();
    await changePassword(user);
    await screen.findByText(/Your password has been changed/);

    await changePassword(user, '', '');

    expect(screen.queryByText(/Your password has been changed/)).not.toBeInTheDocument();
  });

  it('sends one request for a double submit and keeps focus on the busy button', async () => {
    const pending = deferred();
    install({ [CHANGE_PASSWORD]: () => pending.promise });
    const { user } = await openAccount();
    await changePassword(user);

    await user.click(screen.getByRole('button', { name: 'Saving...' }));

    expect(requestsTo(fetchMock, CHANGE_PASSWORD)).toBe(1);
    expect(screen.getByRole('button', { name: 'Saving...' })).toHaveFocus();
    await act(async () => pending.resolve(jsonResponse(200, {})));
  });
});

describe('Email section', () => {
  it('shows the current email, a typed new email field and the submit button', async () => {
    await openAccount();

    const field = screen.getByLabelText('New email');
    expect(field).toHaveAttribute('type', 'email');
    expect(field).toHaveAttribute('name', 'newEmail');
    expect(field).toHaveAttribute('autocomplete', 'email');
    expect(
      within(region('Email address')).getByText('Current email: ada@example.com'),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Change email' })).toBeVisible();
  });

  it('sends the trimmed lowercase address with the fixed callback', async () => {
    const { user } = await openAccount();

    await changeEmail(user, '  Ada.New@Example.com ');

    expect(bodiesSentTo(fetchMock, CHANGE_EMAIL)).toEqual([
      { newEmail: 'ada.new@example.com', callbackURL: '/account?email=changed' },
    ]);
  });

  it('clears the field and shows a neutral message without the new address', async () => {
    const { user, router } = await openAccount();

    await changeEmail(user, 'ada.new@example.com');

    const status = await within(region('Email address')).findByRole('status');
    expect(status).toHaveTextContent(
      'We sent a link to your current email address. Open it to approve the change.',
    );
    expect(status).toHaveTextContent('Your email stays the same until you open the second link.');
    expect(status).not.toHaveTextContent('ada.new@example.com');
    expect(screen.getByLabelText('New email')).toHaveValue('');
    expect(router.state.location.search).toBe('');
  });

  it.each([
    ['empty', '', 'Enter a valid email address.'],
    ['not an address', 'nope', 'Enter a valid email address.'],
    ['255 characters', `${'a'.repeat(243)}@example.com`, 'Email must be at most 254 characters.'],
    [
      'the current address',
      'ada@example.com',
      'Enter an email address different from your current one.',
    ],
    [
      'the current address in capitals with spaces',
      '  ADA@Example.com ',
      'Enter an email address different from your current one.',
    ],
  ])('refuses %s without a request', async (_label, value, message) => {
    const { user } = await openAccount();

    await changeEmail(user, value);

    const field = screen.getByLabelText('New email');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveAccessibleDescription(message);
    expect(requestsTo(fetchMock, CHANGE_EMAIL)).toBe(0);
  });

  it('shows the unchanged-address message for validation_failed naming newEmail', async () => {
    install({
      [CHANGE_EMAIL]: () =>
        apiErrorResponse(400, 'validation_failed', [{ path: 'newEmail', message: 'x' }]),
    });
    const { user } = await openAccount();

    await changeEmail(user, 'other@example.com');

    expect(await screen.findByLabelText('New email')).toHaveAccessibleDescription(
      'Enter an email address different from your current one.',
    );
  });

  it.each([
    [
      'validation_failed without a known field',
      () => apiErrorResponse(400, 'validation_failed'),
      CHECK_DETAILS,
    ],
    [
      '429',
      () => apiErrorResponse(429, 'rate_limited'),
      'Too many requests. Wait a minute and try again.',
    ],
    ['403 origin_rejected', () => apiErrorResponse(403, 'origin_rejected'), GENERIC],
    ['500', () => apiErrorResponse(500, 'internal_error'), GENERIC],
    ['a network failure', networkFailure, GENERIC],
  ])('shows an alert for %s and keeps the value', async (_label, handler, message) => {
    install({ [CHANGE_EMAIL]: handler });
    const { user } = await openAccount();

    await changeEmail(user, 'other@example.com');

    expect(await within(region('Email address')).findByRole('alert')).toHaveTextContent(message);
    expect(screen.getByLabelText('New email')).toHaveValue('other@example.com');
  });

  it('accepts an address of exactly 254 characters', async () => {
    const { user } = await openAccount();

    await changeEmail(user, `${'a'.repeat(242)}@example.com`);

    expect(await screen.findByText(/We sent a link to your current email address/)).toBeVisible();
    expect(requestsTo(fetchMock, CHANGE_EMAIL)).toBe(1);
  });

  it('sends one request for a double submit and keeps focus on the busy button', async () => {
    const pending = deferred();
    install({ [CHANGE_EMAIL]: () => pending.promise });
    const { user } = await openAccount();
    await changeEmail(user, 'other@example.com');

    const busy = screen.getByRole('button', { name: 'Sending...' });
    await user.click(busy);

    expect(requestsTo(fetchMock, CHANGE_EMAIL)).toBe(1);
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(busy).toHaveFocus();
    await act(async () => pending.resolve(jsonResponse(200, {})));
  });

  it('empties the status on a new submit, including one that fails validation', async () => {
    const { user } = await openAccount();
    await changeEmail(user, 'other@example.com');
    await screen.findByText(/We sent a link to your current email address/);

    await changeEmail(user, '');

    expect(
      screen.queryByText(/We sent a link to your current email address/),
    ).not.toBeInTheDocument();
  });
});

describe('Email link results', () => {
  it.each([
    [
      '/account?email=approved',
      'status',
      'Change approved. We sent a link to your new email address. Open it within 24 hours to finish the change.',
    ],
    [
      '/account?email=changed',
      'status',
      'Your email address has been changed. Use it to sign in from now on.',
    ],
    [
      '/account?error=TOKEN_EXPIRED',
      'alert',
      'This email change link has expired. Links work for 24 hours. Start the change again below.',
    ],
    [
      '/account?error=INVALID_TOKEN',
      'alert',
      'This email change link is not valid. It may have been used already or be incomplete. Start the change again below.',
    ],
    [
      '/account?error=USER_NOT_FOUND',
      'alert',
      'This email change link is not valid. It may have been used already or be incomplete. Start the change again below.',
    ],
    [
      '/account?error=INVALID_USER',
      'alert',
      'This email change link belongs to another account. Sign in to that account and open the link again.',
    ],
  ])('%s shows its message and removes the query', async (path, role, message) => {
    const { router } = await openAccount(path);

    const result = screen.getAllByRole(role).find((node) => node.textContent === message);
    expect(result).toBeVisible();
    await waitFor(() => expect(router.state.location.search).toBe(''));
    expect(router.state.location.pathname).toBe('/account');
    expect(router.state.location.state).toBeNull();
    expect(router.state.historyAction).toBe('REPLACE');
  });

  it('puts the message between the h1 and the first section', async () => {
    await openAccount('/account?email=approved');

    const message = screen.getByText(/Change approved/);
    const heading = screen.getByRole('heading', { level: 1 });
    expect(
      heading.compareDocumentPosition(message) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      message.compareDocumentPosition(region('Display name')) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it.each([
    '/account?email=whatever',
    '/account?error=nope',
    '/account?email=',
    '/account?error=__proto__',
  ])('%s shows no link message but still removes the query', async (path) => {
    const { router } = await openAccount(path);

    await waitFor(() => expect(router.state.location.search).toBe(''));
    expect(within(screen.getByRole('main')).queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(/whatever|nope|__proto__/)).not.toBeInTheDocument();
    for (const status of within(screen.getByRole('main')).queryAllByRole('status')) {
      expect(status).toBeEmptyDOMElement();
    }
  });

  it('lets the error win when both an error and an email result are in the query', async () => {
    await openAccount('/account?error=TOKEN_EXPIRED&email=approved');

    expect(screen.getByRole('alert')).toHaveTextContent('This email change link has expired');
    expect(screen.queryByText(/Change approved/)).not.toBeInTheDocument();
  });

  it('shows nothing for an unknown error even when the email result is known', async () => {
    const { router } = await openAccount('/account?error=nope&email=approved');

    await waitFor(() => expect(router.state.location.search).toBe(''));
    expect(screen.queryByText(/Change approved/)).not.toBeInTheDocument();
    expect(within(screen.getByRole('main')).queryByRole('alert')).not.toBeInTheDocument();
  });

  // Smoke test only: a fresh render of /account has no query, so it could never show a message anyway.
  // The proof that the query leaves the URL is the "removes the query" cases above.
  it('shows no message after the query was removed and the page is opened again', async () => {
    const { router, unmount } = await openAccount('/account?email=approved');
    await waitFor(() => expect(router.state.location.search).toBe(''));
    unmount();

    await openAccount(router.state.location.pathname);

    expect(screen.queryByText(/Change approved/)).not.toBeInTheDocument();
  });

  it('asks for the session again after email=changed so the current email is the new one', async () => {
    let meCalls = 0;
    install({}, () => {
      meCalls += 1;
      const body = meResponseBody();
      return jsonResponse(200, {
        ...body,
        user: { ...body.user, email: meCalls === 1 ? 'ada@example.com' : 'new@example.com' },
      });
    });
    await openAccount('/account?email=changed');

    expect(await screen.findByText('Current email: new@example.com')).toBeVisible();
    expect(meCalls).toBe(2);
  });

  it('does not ask for the session again after email=approved', async () => {
    let meCalls = 0;
    install({}, () => {
      meCalls += 1;
      return jsonResponse(200, meResponseBody());
    });
    const { router } = await openAccount('/account?email=approved');
    await waitFor(() => expect(router.state.location.search).toBe(''));

    expect(meCalls).toBe(1);
  });

  it('sends a visitor to sign-in with the full next and returns with the message', async () => {
    let signedIn = false;
    install(
      {
        [SIGN_IN]: () => {
          signedIn = true;
          return ok(undefined);
        },
      },
      () =>
        signedIn ? jsonResponse(200, meResponseBody()) : apiErrorResponse(401, 'unauthenticated'),
    );
    const user = userEvent.setup();
    const { router } = renderApp('/account?email=changed');
    await paste(user, await screen.findByLabelText('Email'), 'ada@example.com');
    expect(router.state.location.pathname + router.state.location.search).toBe(
      '/signin?next=%2Faccount%3Femail%3Dchanged',
    );
    await paste(user, screen.getByLabelText('Password'), CURRENT);

    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByText(/Your email address has been changed/)).toBeVisible();
    await waitFor(() => expect(router.state.location.search).toBe(''));
  });
});

describe('Delete account dialog', () => {
  it('explains the deletion and has a Delete account button', async () => {
    await openAccount();

    expect(
      within(region('Delete account')).getByText(
        'Deleting your account removes your sign-in, your sessions and your account data. This cannot be undone.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it.each([
    [
      'a click',
      async (user: User) => user.click(screen.getByRole('button', { name: 'Delete account' })),
    ],
    [
      'Enter',
      async (user: User) => {
        screen.getByRole('button', { name: 'Delete account' }).focus();
        await user.keyboard('{Enter}');
      },
    ],
    [
      'Space',
      async (user: User) => {
        screen.getByRole('button', { name: 'Delete account' }).focus();
        await user.keyboard(' ');
      },
    ],
  ])(
    'opens a modal named, described and focused on the password field with %s',
    async (_label, activate) => {
      const { user } = await openAccount();

      await activate(user);

      const dialog = screen.getByRole('dialog', { name: 'Delete your account?' });
      expect(dialog).toHaveAccessibleDescription(
        'Enter your password to confirm. This cannot be undone.',
      );
      expect(dialog).toHaveAttribute('aria-modal', 'true');
      const field = within(dialog).getByLabelText('Password');
      expect(field).toHaveAttribute('name', 'password');
      expect(field).toHaveAttribute('autocomplete', 'current-password');
      expect(field).toHaveFocus();
      expect(within(dialog).getByRole('button', { name: 'Delete my account' })).toBeVisible();
      expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeVisible();
    },
  );

  it('wraps Tab from Cancel to the password field and Shift+Tab back', async () => {
    const { user } = await openAccount();
    const dialog = await openDeleteDialog(user);

    await user.tab({ shift: true });
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.tab();

    expect(within(dialog).getByLabelText('Password')).toHaveFocus();
  });

  it('closes on Escape without a request and returns focus to the opener', async () => {
    const { user } = await openAccount();
    await openDeleteDialog(user);

    await user.keyboard('{Escape}');

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete account' })).toHaveFocus();
    expect(requestsTo(fetchMock, DELETE)).toBe(0);
  });

  it('closes on Cancel without a request and returns focus to the opener', async () => {
    const { user } = await openAccount();
    const dialog = await openDeleteDialog(user);

    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete account' })).toHaveFocus();
    expect(requestsTo(fetchMock, DELETE)).toBe(0);
  });

  it('stays open when the backdrop is clicked', async () => {
    const { user } = await openAccount();
    const dialog = await openDeleteDialog(user);

    await user.click(dialog);

    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('reopens with an empty password field and no error after a failed attempt', async () => {
    install({ [DELETE]: () => apiErrorResponse(500, 'internal_error') });
    const { user } = await openAccount();
    const dialog = await confirmDelete(user);
    await within(dialog).findByRole('alert');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    const reopened = await openDeleteDialog(user);

    expect(within(reopened).getByLabelText('Password')).toHaveValue('');
    expect(within(reopened).queryByRole('alert')).not.toBeInTheDocument();
    expect(within(reopened).getByLabelText('Password')).not.toHaveAttribute('aria-invalid');
  });
});

describe('Delete account confirmation', () => {
  it('refuses an empty password without a request and focuses the field', async () => {
    const { user } = await openAccount();
    const dialog = await openDeleteDialog(user);

    await user.click(within(dialog).getByRole('button', { name: 'Delete my account' }));

    const field = within(dialog).getByLabelText('Password');
    expect(field).toHaveAccessibleDescription('Enter your password.');
    expect(field).toHaveFocus();
    expect(requestsTo(fetchMock, DELETE)).toBe(0);
  });

  it('refuses a password over 128 characters', async () => {
    const { user } = await openAccount();

    const dialog = await confirmDelete(user, 'p'.repeat(129));

    expect(within(dialog).getByLabelText('Password')).toHaveAccessibleDescription(
      'Password must be at most 128 characters.',
    );
    expect(requestsTo(fetchMock, DELETE)).toBe(0);
  });

  it('accepts a password of exactly 128 characters', async () => {
    const { user } = await openAccount();

    await confirmDelete(user, 'p'.repeat(128));

    await waitFor(() => expect(requestsTo(fetchMock, DELETE)).toBe(1));
  });

  it('shows the busy label while deleting and ignores a second submit, Escape and Cancel', async () => {
    const pending = deferred();
    install({ [DELETE]: () => pending.promise });
    const { user } = await openAccount();
    const dialog = await confirmDelete(user);

    const busy = within(dialog).getByRole('button', { name: 'Deleting...' });
    await user.click(busy);
    expect(busy).toHaveFocus();
    await user.keyboard('{Escape}');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(bodiesSentTo(fetchMock, DELETE)).toEqual([{ password: CURRENT }]);
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await act(async () => pending.resolve(jsonResponse(200, {})));
  });

  it('opens the dialog again when the element closes natively during the request', async () => {
    const pending = deferred();
    install({ [DELETE]: () => pending.promise });
    const { user } = await openAccount();
    const dialog = await confirmDelete(user);

    act(() => dialog.close());

    expect(dialog.open).toBe(true);
    await act(async () => pending.resolve(jsonResponse(200, {})));
  });

  it('keeps the dialog open and clears and focuses the field for a wrong password', async () => {
    install({ [DELETE]: () => apiErrorResponse(400, 'invalid_current_password') });
    const { user } = await openAccount();
    const dialog = await confirmDelete(user);

    const field = within(dialog).getByLabelText('Password');
    await waitFor(() => expect(field).toHaveAttribute('aria-invalid', 'true'));
    expect(field).toHaveAccessibleDescription('The password is incorrect.');
    expect(field).toHaveValue('');
    expect(field).toHaveFocus();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('shows "Enter a valid password." for validation_failed naming password', async () => {
    install({
      [DELETE]: () =>
        apiErrorResponse(400, 'validation_failed', [{ path: 'password', message: 'x' }]),
    });
    const { user } = await openAccount();

    const dialog = await confirmDelete(user);

    expect(await within(dialog).findByText('Enter a valid password.')).toBeVisible();
  });

  it.each([
    [
      'validation_failed without a known field',
      () => apiErrorResponse(400, 'validation_failed'),
      CHECK_DETAILS,
    ],
    ['429', () => apiErrorResponse(429, 'rate_limited'), RATE_LIMITED],
    ['403 origin_rejected', () => apiErrorResponse(403, 'origin_rejected'), GENERIC],
    ['500', () => apiErrorResponse(500, 'internal_error'), GENERIC],
    ['a network failure', networkFailure, GENERIC],
  ])('shows an alert inside the open dialog for %s', async (_label, handler, message) => {
    install({ [DELETE]: handler });
    const { user } = await openAccount();

    const dialog = await confirmDelete(user);

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(message);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('replaces the alert on every failed submit so it is announced again', async () => {
    install({ [DELETE]: () => apiErrorResponse(500, 'internal_error') });
    const { user } = await openAccount();
    const dialog = await confirmDelete(user);
    const first = await within(dialog).findByRole('alert');

    await user.click(within(dialog).getByRole('button', { name: 'Delete my account' }));

    await waitFor(() => expect(within(dialog).getByRole('alert')).not.toBe(first));
  });
});

describe('After the account is deleted', () => {
  function recordLocations(router: ReturnType<typeof renderApp>['router']) {
    const seen: string[] = [router.state.location.pathname];
    router.subscribe((state) => seen.push(state.location.pathname));
    return seen;
  }

  it('is already on / when the session cache turns signed out', async () => {
    const { user, router, queryClient } = await openAccount();
    const cacheWhenLeaving: unknown[] = [];
    router.subscribe((state) => {
      if (state.location.pathname === '/') {
        cacheWhenLeaving.push(queryClient.getQueryData(QUERY_KEYS.me));
      }
    });

    await confirmDelete(user);
    await screen.findByText('Your account has been deleted.');
    await waitFor(() => expect(queryClient.getQueryData(QUERY_KEYS.me)).toBeNull());

    expect(cacheWhenLeaving).toHaveLength(1);
    expect(cacheWhenLeaving[0]).not.toBeNull();
  });

  it('lands on / with the confirmation and a signed-out header, never passing through /signin', async () => {
    const { user, router } = await openAccount();
    const seen = recordLocations(router);

    await confirmDelete(user);

    expect(await screen.findByText('Your account has been deleted.')).toBeVisible();
    expect(bodiesSentTo(fetchMock, DELETE)).toEqual([{ password: CURRENT }]);
    expect(
      screen.getByRole('heading', { level: 1, name: 'Interactive presentations, live' }),
    ).toBeVisible();
    expect(await screen.findAllByRole('link', { name: 'Sign in' })).not.toHaveLength(0);
    expect(seen).not.toContain('/signin');
    expect(router.state.location.search).toBe('');
    expect(router.state.historyAction).toBe('REPLACE');
  });

  it('cancels a running session fetch so it cannot restore the signed-in cache', async () => {
    const late = deferred();
    let meCalls = 0;
    let lateSignal: AbortSignal | null | undefined;
    install({ [DELETE]: ok }, (init) => {
      meCalls += 1;
      if (meCalls === 1) return jsonResponse(200, meResponseBody());
      lateSignal = init?.signal;
      return late.promise;
    });
    const { user, queryClient } = await openAccount();
    act(() => void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.me }));
    await waitFor(() => expect(meCalls).toBe(2));

    await confirmDelete(user);
    await screen.findByText('Your account has been deleted.');
    await act(async () => late.resolve(jsonResponse(200, meResponseBody('Ada'))));

    expect(lateSignal?.aborted).toBe(true);
    expect(queryClient.getQueryData(QUERY_KEYS.me)).toBeNull();
  });

  it('turns the session cache to signed out without asking /api/me again', async () => {
    const { user, queryClient } = await openAccount();

    await confirmDelete(user);
    await screen.findByText('Your account has been deleted.');

    expect(queryClient.getQueryData(QUERY_KEYS.me)).toBeNull();
    expect(requestsTo(fetchMock, ME)).toBe(1);
  });
});

describe('A 401 from an account call', () => {
  const unauthenticated = () => apiErrorResponse(401, 'unauthenticated');

  async function expectSignInRedirect(router: ReturnType<typeof renderApp>['router']) {
    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
    expect(router.state.location.pathname + router.state.location.search).toBe(
      '/signin?next=%2Faccount',
    );
    expect(screen.queryByText(GENERIC)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  }

  it.each([
    ['display name', UPDATE, (user: User) => saveName(user, 'Grace')],
    ['password', CHANGE_PASSWORD, (user: User) => changePassword(user)],
    ['email', CHANGE_EMAIL, (user: User) => changeEmail(user, 'other@example.com')],
    [
      'delete',
      DELETE,
      async (user: User) => {
        await confirmDelete(user);
      },
    ],
  ])('on %s redirects to sign-in without a message', async (_label, route, submit) => {
    install({ [route]: unauthenticated });
    const { user, router, queryClient } = await openAccount();

    await submit(user);

    await expectSignInRedirect(router);
    expect(queryClient.getQueryData(QUERY_KEYS.me)).toBeNull();
  });

  it.each([
    ['display name', UPDATE, (user: User) => saveName(user, 'Grace')],
    ['password', CHANGE_PASSWORD, (user: User) => changePassword(user)],
  ])('never shows an error message on %s, not even briefly', async (_label, route, submit) => {
    install({ [route]: unauthenticated });
    const { user, router } = await openAccount();
    const seen: string[] = [];
    const observer = new MutationObserver(() => {
      for (const node of document.querySelectorAll('[role="alert"]')) {
        if (node.textContent) seen.push(node.textContent);
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });

    await submit(user);
    await expectSignInRedirect(router);
    observer.disconnect();

    expect(seen).toEqual([]);
  });

  it('treats a 401 status with another code the same way', async () => {
    install({ [UPDATE]: () => apiErrorResponse(401, 'internal_error') });
    const { user, router } = await openAccount();

    await saveName(user, 'Grace');

    await expectSignInRedirect(router);
  });

  it('treats the code unauthenticated with another status the same way', async () => {
    install({ [UPDATE]: () => apiErrorResponse(403, 'unauthenticated') });
    const { user, router } = await openAccount();

    await saveName(user, 'Grace');

    await expectSignInRedirect(router);
  });

  it('cancels a running session fetch so it cannot restore the signed-in cache', async () => {
    const late = deferred();
    let meCalls = 0;
    let saves = 0;
    install(
      {
        [UPDATE]: () => {
          saves += 1;
          return saves === 1 ? jsonResponse(200, {}) : unauthenticated();
        },
      },
      () => {
        meCalls += 1;
        if (meCalls === 1) return jsonResponse(200, meResponseBody());
        return late.promise;
      },
    );
    const { user, router, queryClient } = await openAccount();
    await saveName(user, 'Grace');
    await waitFor(() => expect(meCalls).toBe(2));

    await saveName(user, 'Grace2');
    await expectSignInRedirect(router);
    await act(async () => late.resolve(jsonResponse(200, meResponseBody('Grace'))));

    expect(queryClient.getQueryData(QUERY_KEYS.me)).toBeNull();
    expect(router.state.location.pathname).toBe('/signin');
  });
});

describe('Privacy', () => {
  it('writes no email or password to storage, the URL or the console', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method),
    );
    const { user, router } = await openAccount();

    await changePassword(user);
    await changeEmail(user, 'secret.new@example.com');
    await screen.findByText(/We sent a link/);

    expect(setItem).not.toHaveBeenCalled();
    expect(`${router.state.location.pathname}${router.state.location.search}`).toBe('/account');
    expect(JSON.stringify(router.state.location.state)).not.toContain('example.com');
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  });
});
