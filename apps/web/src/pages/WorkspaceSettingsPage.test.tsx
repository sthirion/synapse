import type { WorkspaceSummary } from '@synapse/shared';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { QUERY_KEYS } from '../constants/queryKeys';
import {
  apiErrorResponse,
  bodiesSentTo,
  installFetch,
  jsonResponse,
  pending,
  requestsTo,
  signedInAs,
  type Handler,
} from '../test/fetchMock';
import { listPath, pageResponse } from '../test/presentationFixtures';
import { renderApp } from '../test/renderApp';
import {
  ACME_ID,
  BOB_ID,
  LAST_WORKSPACE_KEY,
  PERSONAL_ID,
  ada,
  listResponse,
  member,
  membersResponse,
  personal,
  workspace,
} from '../test/workspaceFixtures';

const ACME = `GET /api/workspaces/${ACME_ID}`;
const MEMBERS = `GET /api/workspaces/${ACME_ID}/members`;
const RENAME = `PATCH /api/workspaces/${ACME_ID}`;
const TRANSFER = `POST /api/workspaces/${ACME_ID}/transfer`;
const DELETE = `DELETE /api/workspaces/${ACME_ID}`;
const SETTINGS = `/w/${ACME_ID}/settings`;

let fetchMock: Mock<typeof fetch>;
/** What `GET /api/workspaces/<acme>` answers; mutations change it like the server would. */
let current: WorkspaceSummary;

interface Setup {
  readonly workspace?: WorkspaceSummary;
  readonly members?: Handler;
  readonly rename?: Handler;
  readonly transfer?: Handler;
  readonly remove?: Handler;
  readonly acme?: Handler;
  readonly list?: Handler;
}

function install(setup: Setup = {}) {
  current = setup.workspace ?? workspace();
  fetchMock = installFetch({
    'GET /api/me': signedInAs('Ada'),
    'GET /api/workspaces': setup.list ?? listResponse(personal, current),
    [`GET /api/workspaces/${PERSONAL_ID}`]: () => jsonResponse(200, { workspace: personal }),
    [`GET ${listPath(ACME_ID)}`]: pageResponse([]),
    [`GET ${listPath(PERSONAL_ID)}`]: pageResponse([]),
    [ACME]: setup.acme ?? (() => jsonResponse(200, { workspace: current })),
    [MEMBERS]: setup.members ?? membersResponse(ada, member()),
    [RENAME]:
      setup.rename ??
      ((init) => {
        const { name } = JSON.parse(String(init?.body)) as { name: string };
        current = { ...current, name };
        return jsonResponse(200, { workspace: current });
      }),
    [TRANSFER]:
      setup.transfer ??
      (() => {
        current = { ...current, role: 'admin', owner: { id: BOB_ID, displayName: 'Bob' } };
        return jsonResponse(200, { workspace: current });
      }),
    [DELETE]: setup.remove ?? (() => new Response(null, { status: 204 })),
  });
}

async function openSettings(setup: Setup = {}, path = SETTINGS) {
  install(setup);
  const user = userEvent.setup();
  const rendered = renderApp(path);
  await screen.findByRole('heading', { level: 1, name: 'Settings' });
  return { user, ...rendered };
}

function status() {
  return screen
    .getAllByRole('status')
    .find(
      (element) =>
        element.className.includes('form__status') &&
        !element.className.includes('workspace-notice'),
    ) as HTMLElement;
}

function notice() {
  return screen
    .getAllByRole('status')
    .find((element) => element.className.includes('workspace-notice')) as HTMLElement;
}

async function rename(user: ReturnType<typeof userEvent.setup>, value: string) {
  const field = screen.getByLabelText('Workspace name');
  await user.clear(field);
  if (value) await user.paste(value);
  await user.click(screen.getByRole('button', { name: 'Save name' }));
}

beforeEach(() => {
  localStorage.clear();
});

describe('Settings for the owner: layout', () => {
  it('shows one h1, the title and a rename form with the current name', async () => {
    await openSettings();

    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(document.title).toBe('Settings - Acme - Synapse');
    expect(screen.getByLabelText('Workspace name')).toHaveValue('Acme');
    expect(screen.getByLabelText('Workspace name')).toHaveAccessibleDescription(
      'Up to 80 characters',
    );
    expect(screen.getByRole('button', { name: 'Delete workspace' })).toBeInTheDocument();
  });

  it('has no accessibility violation', async () => {
    await openSettings();
    await screen.findByLabelText('New owner');

    const result = await axe.run(document.body, {
      rules: { 'color-contrast': { enabled: false } },
    });

    expect(result.violations).toEqual([]);
  });

  it('keeps the 80-character name in the rename field value and the layout with the wrap class', async () => {
    const name = 'N'.repeat(80);
    await openSettings({ workspace: workspace({ name }) });

    expect(screen.getByLabelText('Workspace name')).toHaveValue(name);
    expect(screen.getAllByText(name).find((element) => element.tagName === 'P')).toHaveClass(
      'text-wrap-anywhere',
    );
  });
});

describe('Settings rename', () => {
  it('sends one PATCH with the trimmed name, updates heading and switcher and announces it', async () => {
    const { user, queryClient } = await openSettings();
    queryClient.setQueryData(QUERY_KEYS.workspaces, { workspaces: [] });

    await rename(user, '  Acme Labs  ');

    await waitFor(() => expect(status()).toHaveTextContent('Workspace renamed.'));
    expect(bodiesSentTo(fetchMock, RENAME)).toEqual([{ name: 'Acme Labs' }]);
    expect(document.title).toBe('Settings - Acme Labs - Synapse');
    expect(screen.getByRole('button', { name: 'Acme Labs' })).toBeInTheDocument();
    expect(queryClient.getQueryState(QUERY_KEYS.workspaces)?.isInvalidated).toBe(true);
    expect(screen.getByLabelText('Workspace name')).toHaveValue('Acme Labs');
  });

  it('sends one request for a double submit', async () => {
    let release: (response: Response) => void = () => undefined;
    const { user } = await openSettings({
      rename: () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    });
    await user.clear(screen.getByLabelText('Workspace name'));
    await user.paste('Acme Labs');

    await user.click(screen.getByRole('button', { name: 'Save name' }));
    const busy = await screen.findByRole('button', { name: 'Saving...' });
    await user.click(busy);
    await user.keyboard('{Enter}');

    expect(requestsTo(fetchMock, RENAME)).toBe(1);
    release(jsonResponse(200, { workspace: workspace({ name: 'Acme Labs' }) }));
  });

  it.each([
    ['empty', '', 'Enter a workspace name.'],
    ['81 code points', 'a'.repeat(81), 'Workspace name must be at most 80 characters.'],
    [
      '80 letters and an emoji',
      `${'a'.repeat(80)}😀`,
      'Workspace name must be at most 80 characters.',
    ],
    ['a control character', 'Ac\tme', 'Workspace name cannot contain control characters.'],
  ])('sends nothing for %s', async (_label, value, message) => {
    const { user } = await openSettings();

    await rename(user, value);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(message);
    expect(screen.getByLabelText('Workspace name')).toHaveFocus();
    expect(screen.getByLabelText('Workspace name')).toHaveAttribute(
      'aria-describedby',
      expect.stringContaining(alert.id),
    );
    expect(requestsTo(fetchMock, RENAME)).toBe(0);
  });

  it.each([
    ['79 letters and an emoji', `${'a'.repeat(79)}😀`],
    ['80 emoji', '😀'.repeat(80)],
  ])('accepts %s', async (_label, value) => {
    const { user } = await openSettings();

    await rename(user, value);

    await waitFor(() => expect(requestsTo(fetchMock, RENAME)).toBe(1));
    expect(bodiesSentTo(fetchMock, RENAME)).toEqual([{ name: value }]);
  });

  it('shows the field message for a validation failure on name', async () => {
    const { user } = await openSettings({
      rename: () =>
        apiErrorResponse(400, 'validation_failed', [{ path: 'name', message: 'Server text' }]),
    });

    await rename(user, 'Acme Labs');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Check the workspace name.');
    expect(alert).not.toHaveTextContent('Server text');
  });

  it.each([
    ['a server failure', () => apiErrorResponse(500, 'internal_error')],
    [
      'a network failure',
      () => {
        throw new TypeError('network');
      },
    ],
  ])('shows the generic message and no status for %s', async (_label, handler) => {
    const { user } = await openSettings({ rename: handler });

    await rename(user, 'Acme Labs');

    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong. Try again.');
    expect(status()).toBeEmptyDOMElement();
    expect(screen.getByLabelText('Workspace name')).toHaveValue('Acme Labs');
  });
});

describe('Settings transfer', () => {
  it('requests the members once and lists every member except the owner', async () => {
    await openSettings();

    const select = await screen.findByLabelText('New owner');

    expect(requestsTo(fetchMock, MEMBERS)).toBe(1);
    expect(
      within(select)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Choose a member', 'Bob (bob@example.com)']);
  });

  it('shows the no-member text and no select or button when the owner is alone', async () => {
    await openSettings({ members: membersResponse(ada) });

    expect(
      await screen.findByText('Add a member before you can transfer ownership.'),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('New owner')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Transfer ownership' })).not.toBeInTheDocument();
  });

  it('shows a loading message while the members load', async () => {
    await openSettings({ members: pending });

    expect(await screen.findByText('Loading members...')).toBeInTheDocument();
  });

  it('shows an error with Try again when the members fail and recovers on retry', async () => {
    let failing = true;
    const { user } = await openSettings({
      members: (init) =>
        failing ? apiErrorResponse(500, 'internal_error') : membersResponse(ada, member())(init),
    });

    expect(await screen.findByText('We could not load the members.')).toBeInTheDocument();
    failing = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByLabelText('New owner')).toBeInTheDocument();
    expect(requestsTo(fetchMock, MEMBERS)).toBe(2);
  });

  it('asks for a member and opens no dialog when none is chosen', async () => {
    const { user } = await openSettings();
    await screen.findByLabelText('New owner');

    await user.click(screen.getByRole('button', { name: 'Transfer ownership' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Choose a member.');
    expect(screen.getByLabelText('New owner')).toHaveFocus();
    expect(screen.getByLabelText('New owner')).toHaveAttribute('aria-describedby', alert.id);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(requestsTo(fetchMock, TRANSFER)).toBe(0);
  });

  it('confirms in a dialog that names the member, then transfers once and shows the read-only view', async () => {
    const { user, queryClient } = await openSettings();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    await user.selectOptions(await screen.findByLabelText('New owner'), BOB_ID);

    await user.click(screen.getByRole('button', { name: 'Transfer ownership' }));
    const dialog = screen.getByRole('dialog');
    expect(
      within(dialog).getByRole('heading', { name: 'Transfer ownership to Bob?' }),
    ).toBeInTheDocument();
    expect(dialog).toHaveAccessibleDescription(
      'Bob becomes the owner of this workspace and you become an admin.',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Confirm transfer' }));

    await waitFor(() => expect(status()).toHaveTextContent('Bob is now the owner.'));
    expect(bodiesSentTo(fetchMock, TRANSFER)).toEqual([{ userId: BOB_ID }]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('Only the owner can change these settings.')).toBeInTheDocument();
    expect(screen.queryByLabelText('New owner')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Workspace name')).not.toBeInTheDocument();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: QUERY_KEYS.workspaces });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: QUERY_KEYS.members(ACME_ID) });
    expect(
      queryClient.getQueryData<{ workspace: WorkspaceSummary }>(QUERY_KEYS.workspace(ACME_ID))
        ?.workspace.role,
    ).toBe('admin');
  });

  it('moves focus to the heading once the transfer removed the button', async () => {
    const { user } = await openSettings();
    await user.selectOptions(await screen.findByLabelText('New owner'), BOB_ID);
    await user.click(screen.getByRole('button', { name: 'Transfer ownership' }));

    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Confirm transfer' }),
    );

    await waitFor(() => expect(status()).toHaveTextContent('Bob is now the owner.'));
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toHaveFocus();
  });

  it('sends nothing on Cancel and returns focus to the button', async () => {
    const { user } = await openSettings();
    await user.selectOptions(await screen.findByLabelText('New owner'), BOB_ID);
    const opener = screen.getByRole('button', { name: 'Transfer ownership' });
    await user.click(opener);

    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
    expect(requestsTo(fetchMock, TRANSFER)).toBe(0);
  });

  it('sends nothing on Escape', async () => {
    const { user } = await openSettings();
    await user.selectOptions(await screen.findByLabelText('New owner'), BOB_ID);
    await user.click(screen.getByRole('button', { name: 'Transfer ownership' }));

    await user.keyboard('{Escape}');

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(requestsTo(fetchMock, TRANSFER)).toBe(0);
  });

  it('tells the owner the member left and loads the members again', async () => {
    const { user } = await openSettings({
      transfer: () => apiErrorResponse(404, 'member_not_found'),
    });
    await user.selectOptions(await screen.findByLabelText('New owner'), BOB_ID);
    await user.click(screen.getByRole('button', { name: 'Transfer ownership' }));

    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Confirm transfer' }),
    );

    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent(
      'This person is no longer a member.',
    );
    await waitFor(() => expect(requestsTo(fetchMock, MEMBERS)).toBe(2));
    expect(requestsTo(fetchMock, ACME)).toBe(1);
    expect(screen.queryByText('Your access to this workspace changed.')).not.toBeInTheDocument();
  });

  it('keeps the dialog open with the generic message for another failure', async () => {
    const { user, router } = await openSettings({
      transfer: () => apiErrorResponse(500, 'internal_error'),
    });
    await user.selectOptions(await screen.findByLabelText('New owner'), BOB_ID);
    await user.click(screen.getByRole('button', { name: 'Transfer ownership' }));

    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Confirm transfer' }),
    );

    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent(
      'Something went wrong. Try again.',
    );
    expect(router.state.location.pathname).toBe(SETTINGS);
    expect(status()).toBeEmptyDOMElement();
  });
});

describe('Settings delete', () => {
  async function openDeleteDialog(setup: Setup = {}) {
    const rendered = await openSettings(setup);
    await rendered.user.click(screen.getByRole('button', { name: 'Delete workspace' }));
    return { ...rendered, dialog: screen.getByRole('dialog') };
  }

  async function confirm(
    user: ReturnType<typeof userEvent.setup>,
    dialog: HTMLElement,
    typed: string,
  ) {
    const field = within(dialog).getByLabelText(/Type the workspace name/);
    if (typed) await user.type(field, typed);
    await user.click(within(dialog).getByRole('button', { name: 'Delete forever' }));
  }

  it('explains what is deleted and asks to type the name in a labelled field', async () => {
    const { dialog } = await openDeleteDialog();

    expect(dialog).toHaveAccessibleDescription(
      /memberships and its pending invitations are deleted for everyone/,
    );
    expect(within(dialog).getByLabelText('Type the workspace name Acme to confirm')).toHaveFocus();
  });

  it.each([
    ['different case', 'acme'],
    ['a different name', 'Acme 2'],
    ['nothing', ''],
  ])('sends nothing and shows the mismatch message for %s', async (_label, typed) => {
    const { user, dialog } = await openDeleteDialog();

    await confirm(user, dialog, typed);

    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('The name does not match. Type it exactly as shown.');
    expect(within(dialog).getByLabelText(/Type the workspace name/)).toHaveAttribute(
      'aria-describedby',
      alert.id,
    );
    expect(requestsTo(fetchMock, DELETE)).toBe(0);
  });

  it('sends the trimmed name once, clears the caches and the remembered id and goes to /w', async () => {
    localStorage.setItem(LAST_WORKSPACE_KEY, ACME_ID);
    // The list stays in flight so the location stays on /w.
    const { user, router, queryClient } = await openSettings({ list: pending });
    await screen.findByLabelText('New owner');
    queryClient.setQueryData(QUERY_KEYS.workspaces, { workspaces: [] });
    await user.click(screen.getByRole('button', { name: 'Delete workspace' }));
    const dialog = screen.getByRole('dialog');

    await confirm(user, dialog, '  Acme  ');

    await waitFor(() => expect(router.state.location.pathname).toBe('/w'));
    expect(bodiesSentTo(fetchMock, DELETE)).toEqual([{ confirmName: 'Acme' }]);
    expect(localStorage.getItem(LAST_WORKSPACE_KEY)).toBeNull();
    expect(router.state.historyAction).toBe('REPLACE');
    expect(queryClient.getQueryState(QUERY_KEYS.workspace(ACME_ID))).toBeUndefined();
    expect(queryClient.getQueryState(QUERY_KEYS.members(ACME_ID))).toBeUndefined();
    expect(queryClient.getQueryState(QUERY_KEYS.workspaces)?.isInvalidated).toBe(true);
    // The deleted workspace is not requested again by the page that was left.
    expect(requestsTo(fetchMock, ACME)).toBe(1);
  });

  it('lands on /w and then on the personal workspace', async () => {
    const { user, router, dialog } = await openDeleteDialog();

    await confirm(user, dialog, 'Acme');

    await waitFor(() => expect(router.state.location.pathname).toBe(`/w/${PERSONAL_ID}`));
  });

  it('shows the mismatch message for 400 confirmation_mismatch and keeps the dialog open', async () => {
    const { user, dialog, router } = await openDeleteDialog({
      remove: () => apiErrorResponse(400, 'confirmation_mismatch'),
    });

    await confirm(user, dialog, 'Acme');

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'The name does not match. Type it exactly as shown.',
    );
    expect(dialog).toHaveAttribute('open');
    expect(router.state.location.pathname).toBe(SETTINGS);
  });

  it('shows the generic message for another failure, keeps the dialog open and stays', async () => {
    localStorage.setItem(LAST_WORKSPACE_KEY, ACME_ID);
    const { user, dialog, router } = await openDeleteDialog({
      remove: () => apiErrorResponse(500, 'internal_error'),
    });

    await confirm(user, dialog, 'Acme');

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Something went wrong. Try again.',
    );
    expect(dialog).toHaveAttribute('open');
    expect(router.state.location.pathname).toBe(SETTINGS);
    expect(localStorage.getItem(LAST_WORKSPACE_KEY)).toBe(ACME_ID);
  });

  it('sends nothing on Escape and returns focus to the button', async () => {
    const { user } = await openDeleteDialog();

    await user.keyboard('{Escape}');

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete workspace' })).toHaveFocus();
    expect(requestsTo(fetchMock, DELETE)).toBe(0);
  });
});

describe('Settings for other roles and personal workspaces', () => {
  it.each(['admin', 'editor', 'viewer'] as const)('shows a read-only view for %s', async (role) => {
    await openSettings({ workspace: workspace({ role }) });

    const main = within(screen.getByRole('main'));
    expect(main.getByText('Acme', { selector: 'dd' })).toBeInTheDocument();
    expect(main.getByText('Ada', { selector: 'dd' })).toBeInTheDocument();
    expect(main.getByText('Only the owner can change these settings.')).toBeInTheDocument();
    expect(main.queryByRole('textbox')).not.toBeInTheDocument();
    expect(main.queryByRole('combobox')).not.toBeInTheDocument();
    expect(main.queryByRole('button')).not.toBeInTheDocument();
    expect(requestsTo(fetchMock, MEMBERS)).toBe(0);
    expect(
      fetchMock.mock.calls.map(([input]) => String(input)).filter((path) => path !== '/api/me'),
    ).toEqual([`/api/workspaces/${ACME_ID}`]);
  });

  it('wraps long names in the read-only view', async () => {
    const name = 'N'.repeat(80);
    await openSettings({ workspace: workspace({ role: 'viewer', name }) });

    expect(screen.getByText(name, { selector: 'dd' })).toHaveClass('text-wrap-anywhere');
  });

  it('shows a translated fallback when the owner has no display name', async () => {
    await openSettings({
      workspace: workspace({ role: 'viewer', owner: { id: BOB_ID, displayName: '' } }),
    });

    expect(screen.getByText('The owner', { selector: 'dd' })).toBeInTheDocument();
  });

  it('redirects a personal workspace to its home page with replace', async () => {
    install();
    const { router } = renderApp(`/w/${PERSONAL_ID}/settings`);

    await waitFor(() => expect(router.state.location.pathname).toBe(`/w/${PERSONAL_ID}`));
    expect(router.state.historyAction).toBe('REPLACE');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Presentations' }),
    ).toBeInTheDocument();
  });
});

describe('Settings when access changes', () => {
  it('refetches, shows the notice and the read-only view after 403 forbidden', async () => {
    const { user, queryClient } = await openSettings({
      rename: () => apiErrorResponse(403, 'forbidden'),
    });
    queryClient.setQueryData(QUERY_KEYS.workspaces, { workspaces: [] });
    await screen.findByLabelText('New owner');

    // After the 403 the server reports the new role.
    current = { ...current, role: 'admin' };
    await rename(user, 'Acme Labs');

    await waitFor(() =>
      expect(notice()).toHaveTextContent('Your access to this workspace changed.'),
    );
    await screen.findByText('Only the owner can change these settings.');
    expect(requestsTo(fetchMock, ACME)).toBe(2);
    expect(queryClient.getQueryState(QUERY_KEYS.workspaces)?.isInvalidated).toBe(true);
    expect(screen.queryByLabelText('Workspace name')).not.toBeInTheDocument();
  });

  it('closes an open dialog and shows the not-found page with the notice after 404 workspace_not_found', async () => {
    let gone = false;
    const { user } = await openSettings({
      acme: () =>
        gone
          ? apiErrorResponse(404, 'workspace_not_found')
          : jsonResponse(200, { workspace: current }),
      remove: () => {
        gone = true;
        return apiErrorResponse(404, 'workspace_not_found');
      },
    });
    localStorage.setItem(LAST_WORKSPACE_KEY, ACME_ID);
    await user.click(screen.getByRole('button', { name: 'Delete workspace' }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Type the workspace name/), 'Acme');
    await user.click(within(dialog).getByRole('button', { name: 'Delete forever' }));

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Workspace not found' }),
    ).toBeInTheDocument();
    expect(notice()).toHaveTextContent('Your access to this workspace changed.');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(localStorage.getItem(LAST_WORKSPACE_KEY)).toBeNull();
  });

  it.each([
    ['403 forbidden', () => apiErrorResponse(403, 'forbidden')],
    ['404 workspace_not_found', () => apiErrorResponse(404, 'workspace_not_found')],
  ])(
    'closes the open transfer dialog, shows the notice and refetches after %s',
    async (_label, transfer) => {
      // The refetch still answers owner, so the page stays on the owner view and only the remount can close the dialog.
      const { user } = await openSettings({ transfer });
      await user.selectOptions(await screen.findByLabelText('New owner'), BOB_ID);
      await user.click(screen.getByRole('button', { name: 'Transfer ownership' }));

      await user.click(
        within(screen.getByRole('dialog')).getByRole('button', { name: 'Confirm transfer' }),
      );

      await waitFor(() =>
        expect(notice()).toHaveTextContent('Your access to this workspace changed.'),
      );
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      await waitFor(() => expect(requestsTo(fetchMock, ACME)).toBe(2));
      expect(screen.getByLabelText('New owner')).toHaveValue('');
      expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toHaveFocus();
    },
  );

  it('treats a 404 workspace_not_found on the members request as an access change', async () => {
    await openSettings({ members: () => apiErrorResponse(404, 'workspace_not_found') });

    await waitFor(() =>
      expect(notice()).toHaveTextContent('Your access to this workspace changed.'),
    );
    await waitFor(() => expect(requestsTo(fetchMock, ACME)).toBe(2));
  });

  it('keeps the notice while moving inside the workspace and clears it for another workspace', async () => {
    const { user, router } = await openSettings({
      rename: () => apiErrorResponse(403, 'forbidden'),
    });
    await rename(user, 'Acme Labs');
    await waitFor(() =>
      expect(notice()).toHaveTextContent('Your access to this workspace changed.'),
    );

    await user.click(screen.getByRole('link', { name: 'Library' }));
    expect(notice()).toHaveTextContent('Your access to this workspace changed.');
    await act(() => router.navigate(`/w/${PERSONAL_ID}`));

    await waitFor(() => expect(notice()).toBeEmptyDOMElement());
    await screen.findByRole('heading', { level: 1, name: 'Presentations' });
    await act(() => router.navigate(SETTINGS));

    await screen.findByRole('heading', { level: 1, name: 'Settings' });
    expect(notice()).toBeEmptyDOMElement();
  });

  it.each([
    ['403 cannot_modify_owner', () => apiErrorResponse(403, 'cannot_modify_owner')],
    ['403 origin_rejected', () => apiErrorResponse(403, 'origin_rejected')],
    ['404 member_not_found', () => apiErrorResponse(404, 'member_not_found')],
    ['400 validation_failed', () => apiErrorResponse(400, 'validation_failed')],
    ['503', () => apiErrorResponse(503, 'internal_error')],
  ])('does not treat %s as an access change', async (_label, handler) => {
    const { user, queryClient } = await openSettings({ rename: handler });
    queryClient.setQueryData(QUERY_KEYS.workspaces, { workspaces: [] });

    await rename(user, 'Acme Labs');

    await screen.findByRole('alert');
    expect(requestsTo(fetchMock, ACME)).toBe(1);
    expect(queryClient.getQueryState(QUERY_KEYS.workspaces)?.isInvalidated).toBe(false);
    expect(notice()).toBeEmptyDOMElement();
    expect(screen.getByLabelText('Workspace name')).toBeInTheDocument();
  });

  it('ends the session on 401 instead of showing the notice', async () => {
    const { user, router } = await openSettings({
      rename: () => apiErrorResponse(401, 'unauthenticated'),
    });

    await rename(user, 'Acme Labs');

    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));
  });
});
