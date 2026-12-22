import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  apiErrorResponse,
  bodiesSentTo,
  installFetch,
  jsonResponse,
  requestsTo,
  signedInAs,
  type Handler,
} from '../test/fetchMock';
import { renderApp } from '../test/renderApp';

const ME = 'GET /api/me';
const CHECK = 'GET /api/me/deletion-check';
const DELETE = 'POST /api/auth/delete-user';
const PASSWORD = 'old password 123';

type User = ReturnType<typeof userEvent.setup>;

interface CheckBody {
  readonly blocking: readonly { id: string; name: string; memberCount: number }[];
  readonly deletedWithAccount: readonly { id: string; name: string }[];
}

const ALPHA_ID = '58d1018a-bd23-4a10-99bc-edbc869e2d13';
const ALPHA = { id: ALPHA_ID, name: 'Alpha', memberCount: 2 };
const BETA = { id: '9edda9e4-aa3f-4c5a-99b6-d92e3f0bb1c4', name: 'beta', memberCount: 1 };
const SOLO = { id: '42d905a5-bd76-4413-b079-6c0c091854d3', name: 'solo' };
const TWO = { id: '1a1bdb72-f881-432b-b60f-1830d4471ea0', name: 'Two' };
const XSS_ID = 'f864e190-9ef5-4fa5-b4c5-88ae8828c241';

const NOTHING: CheckBody = { blocking: [], deletedWithAccount: [] };
const BLOCKED: CheckBody = { blocking: [ALPHA, BETA], deletedWithAccount: [SOLO] };

let fetchMock: Mock<typeof fetch>;

function install(routes: Readonly<Record<string, Handler>>) {
  fetchMock = installFetch({ [ME]: signedInAs(), ...routes });
}

const answer =
  (body: CheckBody): Handler =>
  () =>
    jsonResponse(200, body);

function deferred() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function openAccount() {
  const user = userEvent.setup();
  const rendered = renderApp('/account');
  await screen.findByRole('heading', { level: 1, name: 'Account' });
  return { user, ...rendered };
}

async function open(user: User) {
  await user.click(screen.getByRole('button', { name: 'Delete account' }));
  return screen.getByRole<HTMLDialogElement>('dialog', { name: 'Delete your account?' });
}

function confirmButton(dialog: HTMLElement) {
  return within(dialog).getByRole('button', { name: 'Delete my account' });
}

async function openLoaded(user: User) {
  const dialog = await open(user);
  await waitFor(() => expect(within(dialog).queryByRole('status')).not.toBeInTheDocument());
  return dialog;
}

async function typePassword(user: User, dialog: HTMLElement) {
  const field = within(dialog).getByLabelText('Password');
  await user.click(field);
  await user.paste(PASSWORD);
  return field;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('DeleteAccountSection: loading the check', () => {
  it('shows the description, the editable password field and a polite status in order while loading', async () => {
    const pending = deferred();
    install({ [CHECK]: () => pending.promise });
    const { user } = await openAccount();

    const dialog = await open(user);

    const description = within(dialog).getByText(
      'Enter your password to confirm. This cannot be undone.',
    );
    const field = within(dialog).getByLabelText('Password');
    const status = within(dialog).getByRole('status');
    expect(status).toHaveTextContent('Checking your workspaces...');
    expect(
      description.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(field.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.type(field, 'abc');
    expect(field).toHaveValue('abc');
    expect(confirmButton(dialog)).toBeDisabled();
    await act(async () => pending.resolve(jsonResponse(200, NOTHING)));
  });

  it('asks the server again on every opening instead of reusing the answer', async () => {
    install({ [CHECK]: answer(NOTHING) });
    const { user } = await openAccount();
    const dialog = await openLoaded(user);
    expect(requestsTo(fetchMock, CHECK)).toBe(1);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    await open(user);

    await waitFor(() => expect(requestsTo(fetchMock, CHECK)).toBe(2));
  });

  it('does not show the old answer of an earlier opening while the new check loads', async () => {
    let calls = 0;
    const second = deferred();
    install({
      [CHECK]: () => {
        calls += 1;
        return calls === 1 ? jsonResponse(200, BLOCKED) : second.promise;
      },
    });
    const { user } = await openAccount();
    const first = await openLoaded(user);
    await user.click(within(first).getByRole('button', { name: 'Cancel' }));

    const reopened = await open(user);

    expect(within(reopened).queryByText('Alpha')).not.toBeInTheDocument();
    await act(async () => second.resolve(jsonResponse(200, NOTHING)));
  });

  it.each([
    ['a 500', () => apiErrorResponse(500, 'internal_error')],
    [
      'a network failure',
      () => {
        throw new TypeError('Failed to fetch');
      },
    ],
  ])(
    'shows an alert and a retry button for %s, and keeps confirm disabled',
    async (_label, fail) => {
      let calls = 0;
      install({
        [CHECK]: () => {
          calls += 1;
          return calls === 1 ? fail() : jsonResponse(200, NOTHING);
        },
      });
      const { user } = await openAccount();

      const dialog = await open(user);

      expect(await within(dialog).findByRole('alert')).toHaveTextContent(
        'We could not check your workspaces.',
      );
      expect(confirmButton(dialog)).toBeDisabled();
      await user.click(within(dialog).getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(confirmButton(dialog)).toBeEnabled());
      expect(requestsTo(fetchMock, CHECK)).toBe(2);
      expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
    },
  );

  it('ends the session when the check answers 401', async () => {
    install({ [CHECK]: () => apiErrorResponse(401, 'unauthenticated') });
    const { user, router } = await openAccount();

    await open(user);

    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
    expect(router.state.location.pathname).toBe('/signin');
    expect(screen.queryByText('We could not check your workspaces.')).not.toBeInTheDocument();
  });
});

describe('DeleteAccountSection: blocking workspaces', () => {
  it('lists each blocking workspace with its member count and a settings link, and disables confirm', async () => {
    install({ [CHECK]: answer(BLOCKED) });
    const { user } = await openAccount();

    const dialog = await openLoaded(user);

    expect(
      within(dialog).getByRole('heading', { name: 'These workspaces block the deletion' }),
    ).toBeVisible();
    expect(
      within(dialog).getByText('Transfer ownership or delete these workspaces first.'),
    ).toBeVisible();
    const lists = within(dialog).getAllByRole('list');
    const blocking = within(lists[0] as HTMLElement).getAllByRole('listitem');
    expect(blocking).toHaveLength(2);
    expect(blocking[0]).toHaveTextContent('Alpha');
    expect(blocking[0]).toHaveTextContent('2 members');
    expect(blocking[1]).toHaveTextContent('1 member');
    expect(blocking[1]).not.toHaveTextContent('1 members');
    const link = within(dialog).getByRole('link', { name: 'Settings of Alpha' });
    expect(link).toHaveAttribute('href', `/w/${ALPHA_ID}/settings`);
    expect(confirmButton(dialog)).toHaveAttribute('disabled');
    expect(within(dialog).getByLabelText('Password')).toBeVisible();
  });

  it('renders no blocking section and enables confirm when nothing blocks', async () => {
    install({ [CHECK]: answer({ blocking: [], deletedWithAccount: [SOLO] }) });
    const { user } = await openAccount();

    const dialog = await openLoaded(user);

    expect(
      within(dialog).queryByRole('heading', { name: 'These workspaces block the deletion' }),
    ).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('link')).not.toBeInTheDocument();
    expect(confirmButton(dialog)).toBeEnabled();
  });

  it.each([
    ['loading', () => new Promise<Response>(() => undefined)],
    ['failed', () => apiErrorResponse(500, 'internal_error')],
    ['returning a blocking list', () => jsonResponse(200, BLOCKED)],
  ])('does not send the delete request on Enter while the check is %s', async (state, handler) => {
    install({ [CHECK]: handler, [DELETE]: () => jsonResponse(200, {}) });
    const { user } = await openAccount();
    const dialog = await open(user);
    if (state !== 'loading') {
      await waitFor(() => expect(within(dialog).queryByRole('status')).not.toBeInTheDocument());
    }

    const field = await typePassword(user, dialog);
    await user.keyboard('{Enter}');
    // The handler must refuse on its own, whatever the browser does with a disabled button.
    fireEvent.submit(dialog.querySelector('form') as HTMLFormElement);

    expect(requestsTo(fetchMock, DELETE)).toBe(0);
    expect(field).toHaveValue(PASSWORD);
  });
});

describe('DeleteAccountSection: workspaces deleted with the account', () => {
  it('lists the workspaces under their heading and states that the personal workspace goes too', async () => {
    install({
      [CHECK]: answer({ blocking: [], deletedWithAccount: [SOLO, TWO] }),
    });
    const { user } = await openAccount();

    const dialog = await openLoaded(user);

    const heading = within(dialog).getByRole('heading', {
      name: 'These workspaces will be deleted with your account',
    });
    expect(heading.tagName).toBe('H3');
    const items = within(within(dialog).getByRole('list')).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual(['solo', 'Two']);
    expect(within(dialog).getByText('Your personal workspace is deleted too.')).toBeVisible();
  });

  it('shows only the personal workspace sentence when nothing else is deleted', async () => {
    install({ [CHECK]: answer(NOTHING) });
    const { user } = await openAccount();

    const dialog = await openLoaded(user);

    expect(within(dialog).queryByRole('list')).not.toBeInTheDocument();
    expect(
      within(dialog).queryByRole('heading', {
        name: 'These workspaces will be deleted with your account',
      }),
    ).not.toBeInTheDocument();
    expect(within(dialog).getByText('Your personal workspace is deleted too.')).toBeVisible();
  });

  it('renders a workspace name as text in an element with the wrapping class', async () => {
    const name = '<b>x</b>';
    install({
      [CHECK]: answer({
        blocking: [{ id: ALPHA_ID, name, memberCount: 3 }],
        deletedWithAccount: [{ id: XSS_ID, name }],
      }),
    });
    const { user } = await openAccount();

    const dialog = await openLoaded(user);

    const names = within(dialog).getAllByText(name);
    expect(names).toHaveLength(2);
    for (const element of names) {
      expect(element).toHaveClass('account-delete__workspace-name');
    }
    expect(dialog.querySelector('b')).toBeNull();
  });
});

describe('DeleteAccountSection: the delete call answers 409', () => {
  function blockedMeanwhile() {
    let calls = 0;
    install({
      [CHECK]: () => {
        calls += 1;
        return jsonResponse(200, calls === 1 ? NOTHING : BLOCKED);
      },
      [DELETE]: () => apiErrorResponse(409, 'owns_shared_workspaces'),
    });
  }

  it('reloads the check, shows the new list, disables confirm and announces the notice', async () => {
    blockedMeanwhile();
    const { user, router } = await openAccount();
    const dialog = await openLoaded(user);
    await typePassword(user, dialog);

    await user.click(confirmButton(dialog));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'A workspace now blocks the deletion. Transfer ownership or delete it first.',
    );
    expect(await within(dialog).findByRole('link', { name: 'Settings of Alpha' })).toBeVisible();
    await waitFor(() => expect(confirmButton(dialog)).toBeDisabled());
    expect(requestsTo(fetchMock, CHECK)).toBe(2);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/account');
  });

  it('moves focus from the disabled confirm button to the password field', async () => {
    blockedMeanwhile();
    const { user } = await openAccount();
    const dialog = await openLoaded(user);
    await typePassword(user, dialog);

    await user.click(confirmButton(dialog));

    await waitFor(() => expect(confirmButton(dialog)).toBeDisabled());
    expect(within(dialog).getByLabelText('Password')).toHaveFocus();
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
  });

  it('leaves focus on the password field after an Enter submission', async () => {
    blockedMeanwhile();
    const { user } = await openAccount();
    const dialog = await openLoaded(user);
    const field = await typePassword(user, dialog);

    await user.keyboard('{Enter}');

    await waitFor(() => expect(confirmButton(dialog)).toBeDisabled());
    expect(field).toHaveFocus();
  });

  it('keeps confirm disabled and sends no second delete on Enter while the second check is pending', async () => {
    let calls = 0;
    const second = deferred();
    install({
      [CHECK]: () => {
        calls += 1;
        return calls === 1 ? jsonResponse(200, NOTHING) : second.promise;
      },
      [DELETE]: () => apiErrorResponse(409, 'owns_shared_workspaces'),
    });
    const { user } = await openAccount();
    const dialog = await openLoaded(user);
    const field = await typePassword(user, dialog);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(requestsTo(fetchMock, CHECK)).toBe(2));
    await waitFor(() => expect(requestsTo(fetchMock, DELETE)).toBe(1));

    await user.keyboard('{Enter}');

    expect(confirmButton(dialog)).toBeDisabled();
    expect(requestsTo(fetchMock, DELETE)).toBe(1);
    expect(field).toHaveFocus();
    await act(async () => second.resolve(jsonResponse(200, BLOCKED)));
  });

  it('keeps the existing behaviour for a wrong password and does not reload the check', async () => {
    install({
      [CHECK]: answer(NOTHING),
      [DELETE]: () => apiErrorResponse(400, 'invalid_current_password'),
    });
    const { user } = await openAccount();
    const dialog = await openLoaded(user);
    const field = await typePassword(user, dialog);

    await user.click(confirmButton(dialog));

    await waitFor(() => expect(field).toHaveAttribute('aria-invalid', 'true'));
    expect(field).toHaveValue('');
    expect(field).toHaveAccessibleDescription('The password is incorrect.');
    expect(requestsTo(fetchMock, CHECK)).toBe(1);
    expect(confirmButton(dialog)).toBeEnabled();
    expect(bodiesSentTo(fetchMock, DELETE)).toEqual([{ password: PASSWORD }]);
  });
});

describe('DeleteAccountSection: accessibility and focus', () => {
  it('has no axe violations with both lists shown', async () => {
    install({ [CHECK]: answer(BLOCKED) });
    const { user } = await openAccount();
    const dialog = await openLoaded(user);

    // jsdom cannot compute colours, so the contrast rule cannot run here.
    const results = await axe.run(dialog, { rules: { 'color-contrast': { enabled: false } } });

    expect(results.violations).toEqual([]);
  });

  it('focuses the password field on open and keeps it there when the check settles', async () => {
    const pending = deferred();
    install({ [CHECK]: () => pending.promise });
    const { user } = await openAccount();
    const dialog = await open(user);
    const field = within(dialog).getByLabelText('Password');
    expect(field).toHaveFocus();

    await act(async () => pending.resolve(jsonResponse(200, BLOCKED)));

    await within(dialog).findByRole('link', { name: 'Settings of Alpha' });
    expect(field).toHaveFocus();
  });

  it('reaches the blocking links after the password field and keeps Tab inside the dialog', async () => {
    install({ [CHECK]: answer(BLOCKED) });
    const { user } = await openAccount();
    const dialog = await openLoaded(user);

    await user.tab();
    expect(within(dialog).getByRole('button', { name: 'Show password' })).toHaveFocus();
    await user.tab();
    expect(within(dialog).getByRole('link', { name: 'Settings of Alpha' })).toHaveFocus();
    await user.tab();
    expect(within(dialog).getByRole('link', { name: 'Settings of beta' })).toHaveFocus();
    await user.tab();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.tab();

    expect(within(dialog).getByLabelText('Password')).toHaveFocus();
  });
});
