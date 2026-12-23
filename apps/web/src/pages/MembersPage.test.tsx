import type {
  InvitationSummary,
  MemberSummary,
  WorkspaceRole,
  WorkspaceSummary,
} from '@synapse/shared';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { QUERY_KEYS } from '../constants/queryKeys';
import { i18n } from '../i18n';
import {
  apiErrorResponse,
  bodiesSentTo,
  installFetch,
  jsonResponse,
  pending,
  requestsTo,
  signedInPerson,
  signedOut,
  type Handler,
} from '../test/fetchMock';
import { listPath, pageResponse } from '../test/presentationFixtures';
import { renderApp } from '../test/renderApp';
import {
  ACME_ID,
  BOB_ID,
  CAROL_ID,
  DAN_ID,
  INVITATION_1,
  INVITATION_2,
  LAST_WORKSPACE_KEY,
  OTHER_ID,
  PERSONAL_ID,
  ada,
  invitation,
  member,
  personal,
  workspace,
} from '../test/workspaceFixtures';

const ACME = `GET /api/workspaces/${ACME_ID}`;
const MEMBERS = `GET /api/workspaces/${ACME_ID}/members`;
const INVITATIONS = `GET /api/workspaces/${ACME_ID}/invitations`;
const INVITE = `POST /api/workspaces/${ACME_ID}/invitations`;
const LEAVE = `POST /api/workspaces/${ACME_ID}/leave`;
const resendKey = (id: string) => `POST /api/workspaces/${ACME_ID}/invitations/${id}/resend`;
const revokeKey = (id: string) => `DELETE /api/workspaces/${ACME_ID}/invitations/${id}`;
const roleKey = (id: string) => `PATCH /api/workspaces/${ACME_ID}/members/${id}`;
const removeKey = (id: string) => `DELETE /api/workspaces/${ACME_ID}/members/${id}`;
const MEMBERS_PATH = `/w/${ACME_ID}/members`;

const bob = member();
const carol = member({
  userId: CAROL_ID,
  displayName: 'Carol',
  email: 'carol@example.com',
  role: 'viewer',
});
const dan = member({
  userId: DAN_ID,
  displayName: 'Dan',
  email: 'dan@example.com',
  role: 'admin',
});

interface State {
  workspace: WorkspaceSummary;
  members: MemberSummary[];
  invitations: InvitationSummary[];
  caller: MemberSummary;
}

let fetchMock: Mock<typeof fetch>;
let state: State;

type Overrides = Readonly<Record<string, Handler>>;

interface Setup {
  readonly role?: WorkspaceRole;
  readonly caller?: MemberSummary;
  readonly members?: MemberSummary[];
  readonly invitations?: InvitationSummary[];
  readonly routes?: Overrides;
}

const CALLER_BY_ROLE: Record<WorkspaceRole, MemberSummary> = {
  owner: ada,
  admin: dan,
  editor: bob,
  viewer: carol,
};

function install(setup: Setup = {}) {
  const role = setup.role ?? 'owner';
  state = {
    workspace: workspace({ role }),
    members: setup.members ?? [ada, dan, bob, carol],
    invitations: setup.invitations ?? [invitation()],
    caller: setup.caller ?? CALLER_BY_ROLE[role],
  };
  const sessionOf = () => signedInPerson(state.caller)(undefined);
  fetchMock = installFetch({
    'GET /api/me': sessionOf,
    'GET /api/workspaces': () => jsonResponse(200, { workspaces: [personal, state.workspace] }),
    [`GET /api/workspaces/${PERSONAL_ID}`]: () => jsonResponse(200, { workspace: personal }),
    [`GET ${listPath(ACME_ID)}`]: pageResponse([]),
    [`GET ${listPath(PERSONAL_ID)}`]: pageResponse([]),
    [ACME]: () => jsonResponse(200, { workspace: state.workspace }),
    [MEMBERS]: () => jsonResponse(200, { members: state.members }),
    [INVITATIONS]: () => jsonResponse(200, { invitations: state.invitations }),
    [INVITE]: (init) => {
      const body = JSON.parse(String(init?.body)) as { email: string; role: 'viewer' };
      const created = invitation({ id: INVITATION_2, email: body.email, role: body.role });
      state.invitations = [created, ...state.invitations];
      return jsonResponse(201, { invitation: created });
    },
    [resendKey(INVITATION_1)]: () => jsonResponse(200, { invitation: state.invitations[0] }),
    [revokeKey(INVITATION_1)]: () => {
      state.invitations = state.invitations.filter((item) => item.id !== INVITATION_1);
      return new Response(null, { status: 204 });
    },
    [roleKey(BOB_ID)]: (init) => {
      const { role: next } = JSON.parse(String(init?.body)) as { role: 'viewer' };
      state.members = state.members.map((item) =>
        item.userId === BOB_ID ? { ...item, role: next } : item,
      );
      return jsonResponse(200, { member: state.members.find((item) => item.userId === BOB_ID) });
    },
    [removeKey(BOB_ID)]: () => {
      state.members = state.members.filter((item) => item.userId !== BOB_ID);
      return new Response(null, { status: 204 });
    },
    [LEAVE]: () => new Response(null, { status: 204 }),
    ...setup.routes,
  });
}

async function openMembers(setup: Setup = {}, path = MEMBERS_PATH) {
  install(setup);
  const user = userEvent.setup();
  const rendered = renderApp(path);
  await screen.findByRole('heading', { level: 1, name: 'Members' });
  await waitFor(() =>
    expect(screen.queryByText(/^Loading (members|invitations)\.\.\.$/)).not.toBeInTheDocument(),
  );
  return { user, ...rendered };
}

function rowOf(text: string): HTMLElement {
  return screen.getByText(text).closest('li') as HTMLElement;
}

/** Lets pending effects and timers run, so a request loop would show up in the counts. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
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

async function sendInvite(user: ReturnType<typeof userEvent.setup>, email = 'bob2@example.com') {
  await user.clear(screen.getByLabelText('Email'));
  if (email) await user.type(screen.getByLabelText('Email'), email);
  await user.click(screen.getByRole('button', { name: 'Send invitation' }));
}

beforeEach(() => {
  localStorage.clear();
});

describe('Members page: route and navigation (AC-1)', () => {
  it('shows Library, Archive, Members, Settings with Members current, one h1 and the title', async () => {
    await openMembers();

    const nav = screen.getByRole('navigation', { name: 'Workspace' });
    expect(
      within(nav)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Library', 'Archive', 'Members', 'Settings']);
    expect(within(nav).getByRole('link', { name: 'Members' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(document.title).toBe('Members - Acme - Synapse');
  });

  it('replaces the location of a personal workspace and sends no members request', async () => {
    install();
    const rendered = renderApp(`/w/${PERSONAL_ID}/members`);

    await screen.findByRole('heading', { level: 1, name: 'Presentations' });

    expect(rendered.router.state.location.pathname).toBe(`/w/${PERSONAL_ID}`);
    expect(rendered.router.state.historyAction).toBe('REPLACE');
    expect(requestsTo(fetchMock, `GET /api/workspaces/${PERSONAL_ID}/members`)).toBe(0);
    expect(requestsTo(fetchMock, `GET /api/workspaces/${PERSONAL_ID}/invitations`)).toBe(0);
    expect(screen.queryByRole('link', { name: 'Members' })).not.toBeInTheDocument();
  });

  it('sends a signed-out visitor to sign-in with the members path as next', async () => {
    installFetch({ 'GET /api/me': signedOut });
    const { router } = renderApp(MEMBERS_PATH);

    await screen.findByRole('heading', { level: 1, name: 'Sign in' });

    expect(router.state.location.pathname + router.state.location.search).toBe(
      `/signin?next=${encodeURIComponent(MEMBERS_PATH)}`,
    );
  });

  it('shows the not-found page for an unknown workspace', async () => {
    install({
      routes: {
        [`GET /api/workspaces/${OTHER_ID}`]: () => apiErrorResponse(404, 'workspace_not_found'),
      },
    });
    renderApp(`/w/${OTHER_ID}/members`);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Workspace not found' }),
    ).toBeInTheDocument();
  });
});

describe('Members page: member list (AC-2)', () => {
  it('lists every member in API order with the caller marked and requests the list once', async () => {
    await openMembers({ role: 'viewer' });

    const names = screen
      .getAllByRole('listitem')
      .map((item) => item.querySelector('.member-row__name')?.textContent)
      .filter(Boolean);
    expect(names).toEqual(['Ada', 'Dan', 'Bob', 'Carol (you)']);
    expect(within(rowOf('ada@example.com')).getByText('Owner')).toBeInTheDocument();
    expect(within(rowOf('dan@example.com')).getByText('Admin')).toBeInTheDocument();
    expect(requestsTo(fetchMock, MEMBERS)).toBe(1);
  });

  it('keeps a 50-character name and a 254-character email in the DOM with the wrap class', async () => {
    const longName = 'N'.repeat(50);
    const longEmail = `${'e'.repeat(242)}@example.com`;
    await openMembers({
      role: 'viewer',
      members: [
        ada,
        member({ userId: DAN_ID, displayName: longName, email: longEmail, role: 'admin' }),
        carol,
      ],
    });

    expect(longEmail).toHaveLength(254);
    expect(screen.getByText(longName)).toHaveClass('text-wrap-anywhere');
    expect(screen.getByText(longEmail)).toHaveClass('text-wrap-anywhere');
  });

  it('renders a display name that looks like HTML as text', async () => {
    const name = '<script>alert(1)</script>';
    await openMembers({
      role: 'viewer',
      members: [ada, member({ userId: DAN_ID, displayName: name, role: 'admin' }), carol],
    });

    expect(screen.getByText(name)).toBeInTheDocument();
    expect(document.querySelector('script')).toBeNull();
  });

  it('shows a loading message while the list loads', async () => {
    install({ routes: { [MEMBERS]: pending } });
    renderApp(MEMBERS_PATH);

    expect(await screen.findByText('Loading members...')).toBeInTheDocument();
  });

  it('shows an error with Try again and recovers on retry', async () => {
    let failing = true;
    const { user } = await openMembers({
      routes: {
        [MEMBERS]: () =>
          failing
            ? apiErrorResponse(500, 'internal_error')
            : jsonResponse(200, { members: state.members }),
      },
    });

    expect(await screen.findByText('We could not load the members.')).toBeInTheDocument();
    failing = false;
    await user.click(screen.getAllByRole('button', { name: 'Try again' })[0] as HTMLElement);

    expect(await screen.findByText('dan@example.com')).toBeInTheDocument();
    expect(requestsTo(fetchMock, MEMBERS)).toBe(2);
  });
});

describe('Members page: controls per role (AC-3)', () => {
  it.each([
    ['owner', true, true, false],
    ['admin', true, true, true],
    ['editor', false, false, true],
    ['viewer', false, false, true],
  ] as const)(
    'for %s: invite form %s, row controls %s, leave button %s',
    async (role, invite, manage, leave) => {
      await openMembers({ role });

      expect(!!screen.queryByRole('button', { name: 'Send invitation' })).toBe(invite);
      expect(!!screen.queryByRole('button', { name: 'Remove Bob' })).toBe(manage);
      expect(!!screen.queryByLabelText('Role for Bob')).toBe(manage);
      expect(!!screen.queryByRole('button', { name: 'Leave workspace' })).toBe(leave);
      expect(!!screen.queryByRole('heading', { name: 'Pending invitations' })).toBe(invite);
      expect(requestsTo(fetchMock, INVITATIONS)).toBe(invite ? 1 : 0);
    },
  );

  it('gives neither the owner row nor the caller row a control, even to the owner', async () => {
    await openMembers({ role: 'admin' });

    expect(screen.queryByLabelText('Role for Ada')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove Ada' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Role for Dan')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove Dan' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Role for Bob')).toBeInTheDocument();
  });

  it('leaves no invite, role, remove, resend or revoke control in the DOM for an editor', async () => {
    await openMembers({ role: 'editor' });

    expect(
      screen.queryByRole('button', { name: /^(Resend|Revoke|Remove|Change role)/ }),
    ).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send invitation' })).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('tells the owner they cannot leave and links to the settings', async () => {
    await openMembers({ role: 'owner' });

    expect(screen.queryByRole('button', { name: 'Leave workspace' })).not.toBeInTheDocument();
    expect(
      screen.getByText(/As the owner you cannot leave this workspace\. Transfer ownership/),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open the settings' })).toHaveAttribute(
      'href',
      `/w/${ACME_ID}/settings`,
    );
  });
});

describe('Members page: invite (AC-4)', () => {
  it('offers Admin, Editor and Viewer with Viewer selected', async () => {
    await openMembers();

    const select = screen.getByLabelText('Role');
    expect(
      within(select)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Admin', 'Editor', 'Viewer']);
    expect(select).toHaveValue('viewer');
  });

  it.each([
    ['empty', '', 'Enter a valid email address.'],
    ['malformed', 'not-an-email', 'Enter a valid email address.'],
    [
      'over 254 characters',
      `${'a'.repeat(243)}@example.com`,
      'Email must be at most 254 characters.',
    ],
  ])(
    'refuses %s client-side, announces it on the field and focuses it',
    async (_label, email, message) => {
      const { user } = await openMembers();

      await sendInvite(user, email);

      const field = screen.getByLabelText('Email');
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(message);
      expect(field).toHaveAttribute('aria-describedby', alert.id);
      expect(field).toHaveFocus();
      expect(requestsTo(fetchMock, INVITE)).toBe(0);
    },
  );

  it('accepts an email of exactly 254 characters', async () => {
    const { user } = await openMembers();
    const email = `${'a'.repeat(242)}@example.com`;

    await sendInvite(user, email);

    await waitFor(() => expect(bodiesSentTo(fetchMock, INVITE)).toHaveLength(1));
    expect(email).toHaveLength(254);
  });

  it('sends one trimmed, lowercased invitation on a double submit and resets the email only', async () => {
    const { user } = await openMembers();
    await user.type(screen.getByLabelText('Email'), ' Bob2@Example.COM ');
    await user.selectOptions(screen.getByLabelText('Role'), 'editor');

    await user.dblClick(screen.getByRole('button', { name: 'Send invitation' }));

    await waitFor(() => expect(status()).toHaveTextContent('Invitation sent to bob2@example.com.'));
    expect(bodiesSentTo(fetchMock, INVITE)).toEqual([
      { email: 'bob2@example.com', role: 'editor' },
    ]);
    expect(await screen.findByText('bob2@example.com')).toBeInTheDocument();
    expect(screen.getByLabelText('Email')).toHaveValue('');
    expect(screen.getByLabelText('Role')).toHaveValue('editor');
  });

  it.each([
    [
      '409 already_member',
      () => apiErrorResponse(409, 'already_member'),
      'bob2@example.com is already a member of this workspace.',
    ],
    [
      '409 too_many_invitations',
      () => apiErrorResponse(409, 'too_many_invitations'),
      'This workspace has 100 pending invitations. Revoke some before you invite more.',
    ],
    [
      '429 rate_limited',
      () => apiErrorResponse(429, 'rate_limited'),
      'You have sent many invitations recently. Try again later.',
    ],
    [
      '400 validation_failed on email',
      () => apiErrorResponse(400, 'validation_failed', [{ path: 'email', message: 'bad' }]),
      'Enter a valid email address.',
    ],
    [
      '400 validation_failed on role',
      () => apiErrorResponse(400, 'validation_failed', [{ path: 'role', message: 'bad' }]),
      'Choose a role.',
    ],
    ['500', () => apiErrorResponse(500, 'internal_error'), 'Something went wrong. Try again.'],
  ])(
    'shows the message for %s, keeps the typed email and changes no list',
    async (_label, handler, message) => {
      const { user } = await openMembers({ routes: { [INVITE]: handler } });

      await sendInvite(user);

      expect(await screen.findByText(message)).toBeInTheDocument();
      expect(screen.getByLabelText('Email')).toHaveValue('bob2@example.com');
      expect(screen.getByText('newbie@example.com')).toBeInTheDocument();
      expect(screen.queryByText('Invitation sent to bob2@example.com.')).not.toBeInTheDocument();
    },
  );

  it('ties the already-a-member message to the email field', async () => {
    const { user } = await openMembers({
      routes: { [INVITE]: () => apiErrorResponse(409, 'already_member') },
    });

    await sendInvite(user);

    const alert = await screen.findByRole('alert');
    expect(screen.getByLabelText('Email')).toHaveAttribute('aria-describedby', alert.id);
  });
});

describe('Members page: pending invitations (AC-5)', () => {
  it('lists newest first with role, inviter, former member and a date-only expiry', async () => {
    await openMembers({
      invitations: [
        invitation({
          id: INVITATION_2,
          email: 'second@example.com',
          role: 'admin',
          invitedBy: null,
          expiresAt: '2030-03-20T12:00:00.000Z',
        }),
        invitation(),
      ],
    });

    const items = screen
      .getAllByRole('listitem')
      .filter(
        (item) =>
          item.textContent?.includes('@example.com') &&
          item.querySelector('button[aria-label^="Revoke"]'),
      );
    expect(items.map((item) => item.querySelector('.member-row__name')?.textContent)).toEqual([
      'second@example.com',
      'newbie@example.com',
    ]);
    const second = within(rowOf('second@example.com'));
    expect(second.getByText('Admin')).toBeInTheDocument();
    expect(second.getByText('Invited by a former member')).toBeInTheDocument();
    expect(
      second.getByText(
        i18n.t('members.pending.expires', { date: new Date('2030-03-20T12:00:00.000Z') }),
      ),
    ).toBeInTheDocument();
    const first = within(rowOf('newbie@example.com'));
    expect(first.getByText('Invited by Ada')).toBeInTheDocument();
    expect(first.getByText('Editor')).toBeInTheDocument();
  });

  it('shows an empty text when nothing is pending', async () => {
    await openMembers({ invitations: [] });

    expect(await screen.findByText('No pending invitations.')).toBeInTheDocument();
  });

  it('shows a loading text while the invitations load', async () => {
    install({ routes: { [INVITATIONS]: pending } });
    renderApp(MEMBERS_PATH);

    expect(await screen.findByText('Loading invitations...')).toBeInTheDocument();
  });

  it('shows an error with Try again and keeps the member list', async () => {
    let failing = true;
    const { user } = await openMembers({
      routes: {
        [INVITATIONS]: () =>
          failing
            ? apiErrorResponse(500, 'internal_error')
            : jsonResponse(200, { invitations: state.invitations }),
      },
    });

    expect(await screen.findByText('We could not load the invitations.')).toBeInTheDocument();
    expect(screen.getByText('bob@example.com')).toBeInTheDocument();
    failing = false;
    const retry = within(
      screen
        .getByRole('heading', { name: 'Pending invitations' })
        .closest('section') as HTMLElement,
    ).getByRole('button', { name: 'Try again' });
    await user.click(retry);

    expect(await screen.findByText('newbie@example.com')).toBeInTheDocument();
  });
});

describe('Members page: resend and revoke (AC-6)', () => {
  it('resends without a body and announces it', async () => {
    const { user } = await openMembers();

    await user.click(
      screen.getByRole('button', { name: 'Resend the invitation to newbie@example.com' }),
    );

    await waitFor(() =>
      expect(status()).toHaveTextContent('Invitation sent again to newbie@example.com.'),
    );
    expect(requestsTo(fetchMock, resendKey(INVITATION_1))).toBe(1);
    expect(bodiesSentTo(fetchMock, resendKey(INVITATION_1))).toEqual([undefined]);
    await waitFor(() => expect(requestsTo(fetchMock, INVITATIONS)).toBe(2));
  });

  it.each([
    [
      '404 invitation_not_found',
      () => apiErrorResponse(404, 'invitation_not_found'),
      'This invitation is no longer pending.',
      2,
    ],
    [
      '429 rate_limited',
      () => apiErrorResponse(429, 'rate_limited'),
      'You have sent many invitations recently. Try again later.',
      1,
    ],
    ['500', () => apiErrorResponse(500, 'internal_error'), 'Something went wrong. Try again.', 1],
  ])('shows the message for a resend answering %s', async (_label, handler, message, lists) => {
    const { user } = await openMembers({ routes: { [resendKey(INVITATION_1)]: handler } });

    await user.click(
      screen.getByRole('button', { name: 'Resend the invitation to newbie@example.com' }),
    );

    expect(await screen.findByText(message)).toBeInTheDocument();
    await waitFor(() => expect(requestsTo(fetchMock, INVITATIONS)).toBe(lists));
    expect(notice()).toBeEmptyDOMElement();
  });

  it('sends one resend request when Resend is pressed twice while it runs', async () => {
    let release: (response: Response) => void = () => undefined;
    const { user } = await openMembers({
      routes: {
        [resendKey(INVITATION_1)]: () =>
          new Promise<Response>((resolve) => {
            release = resolve;
          }),
      },
    });
    const button = screen.getByRole('button', {
      name: 'Resend the invitation to newbie@example.com',
    });

    await user.click(button);
    await user.click(button);
    release(jsonResponse(200, { invitation: state.invitations[0] }));

    await waitFor(() =>
      expect(status()).toHaveTextContent('Invitation sent again to newbie@example.com.'),
    );
    expect(requestsTo(fetchMock, resendKey(INVITATION_1))).toBe(1);
  });

  it('names the email in the dialog; Escape sends nothing and returns focus to Revoke', async () => {
    const { user } = await openMembers();
    const revoke = screen.getByRole('button', {
      name: 'Revoke the invitation to newbie@example.com',
    });

    await user.click(revoke);
    const dialog = screen.getByRole('dialog');
    expect(
      within(dialog).getByRole('heading', { name: 'Revoke the invitation to newbie@example.com?' }),
    ).toBeInTheDocument();
    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(requestsTo(fetchMock, revokeKey(INVITATION_1))).toBe(0);
    expect(revoke).toHaveFocus();
  });

  it('sends nothing for Cancel and returns focus to Revoke', async () => {
    const { user } = await openMembers();
    const revoke = screen.getByRole('button', {
      name: 'Revoke the invitation to newbie@example.com',
    });

    await user.click(revoke);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(requestsTo(fetchMock, revokeKey(INVITATION_1))).toBe(0);
    expect(revoke).toHaveFocus();
  });

  it('revokes once, removes the row, moves focus to the heading and announces it', async () => {
    const { user } = await openMembers();

    await user.click(
      screen.getByRole('button', { name: 'Revoke the invitation to newbie@example.com' }),
    );
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Revoke invitation' }),
    );

    await waitFor(() =>
      expect(status()).toHaveTextContent('Invitation to newbie@example.com revoked.'),
    );
    expect(requestsTo(fetchMock, revokeKey(INVITATION_1))).toBe(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText('newbie@example.com')).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Pending invitations' })).toHaveFocus(),
    );
  });

  it('keeps the dialog open with the message when the invitation is no longer pending, and refetches', async () => {
    const { user } = await openMembers({
      routes: { [revokeKey(INVITATION_1)]: () => apiErrorResponse(404, 'invitation_not_found') },
    });

    await user.click(
      screen.getByRole('button', { name: 'Revoke the invitation to newbie@example.com' }),
    );
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Revoke invitation' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'This invitation is no longer pending.',
    );
    expect(dialog).toHaveAttribute('open');
    await waitFor(() => expect(requestsTo(fetchMock, INVITATIONS)).toBe(2));
    expect(notice()).toBeEmptyDOMElement();
  });

  it('keeps the dialog open with the generic message when the revoke fails', async () => {
    const { user } = await openMembers({
      routes: { [revokeKey(INVITATION_1)]: () => apiErrorResponse(500, 'internal_error') },
    });

    await user.click(
      screen.getByRole('button', { name: 'Revoke the invitation to newbie@example.com' }),
    );
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Revoke invitation' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Something went wrong. Try again.',
    );
    expect(dialog).toHaveAttribute('open');
    expect(screen.getByText('newbie@example.com')).toBeInTheDocument();
  });
});

describe('Members page: change a role (AC-7)', () => {
  it('shows the current role and sends nothing when only the select changes', async () => {
    const { user } = await openMembers();
    const select = screen.getByLabelText('Role for Bob');

    expect(select).toHaveValue('editor');
    await user.selectOptions(select, 'viewer');

    expect(requestsTo(fetchMock, roleKey(BOB_ID))).toBe(0);
  });

  it('sends one PATCH, shows the response role and announces it', async () => {
    const { user } = await openMembers();

    await user.selectOptions(screen.getByLabelText('Role for Bob'), 'viewer');
    await user.click(
      within(rowOf('bob@example.com')).getByRole('button', { name: 'Change role for Bob' }),
    );

    await waitFor(() => expect(status()).toHaveTextContent('Bob is now Viewer.'));
    expect(bodiesSentTo(fetchMock, roleKey(BOB_ID))).toEqual([{ role: 'viewer' }]);
    expect(screen.getByLabelText('Role for Bob')).toHaveValue('viewer');
  });

  it('sends nothing when the current role is submitted', async () => {
    const { user } = await openMembers();

    await user.click(
      within(rowOf('bob@example.com')).getByRole('button', { name: 'Change role for Bob' }),
    );

    expect(requestsTo(fetchMock, roleKey(BOB_ID))).toBe(0);
  });

  it.each([
    [
      '404 member_not_found',
      () => apiErrorResponse(404, 'member_not_found'),
      'This person is no longer a member.',
      2,
    ],
    [
      '403 cannot_modify_owner',
      () => apiErrorResponse(403, 'cannot_modify_owner'),
      "This member's role cannot be changed.",
      2,
    ],
    [
      '409 cannot_modify_self',
      () => apiErrorResponse(409, 'cannot_modify_self'),
      "This member's role cannot be changed.",
      2,
    ],
  ])('shows the message for %s and refetches the list', async (_label, handler, message, lists) => {
    const { user } = await openMembers({ routes: { [roleKey(BOB_ID)]: handler } });

    await user.selectOptions(screen.getByLabelText('Role for Bob'), 'viewer');
    await user.click(
      within(rowOf('bob@example.com')).getByRole('button', { name: 'Change role for Bob' }),
    );

    expect(await screen.findByText(message)).toBeInTheDocument();
    await waitFor(() => expect(requestsTo(fetchMock, MEMBERS)).toBe(lists));
    expect(notice()).toBeEmptyDOMElement();
  });

  it('shows the generic message and returns the select to the stored role on another failure', async () => {
    const { user } = await openMembers({
      routes: { [roleKey(BOB_ID)]: () => apiErrorResponse(500, 'internal_error') },
    });

    await user.selectOptions(screen.getByLabelText('Role for Bob'), 'viewer');
    await user.click(
      within(rowOf('bob@example.com')).getByRole('button', { name: 'Change role for Bob' }),
    );

    expect(await screen.findByText('Something went wrong. Try again.')).toBeInTheDocument();
    expect(screen.getByLabelText('Role for Bob')).toHaveValue('editor');
  });
});

describe('Members page: remove a member (AC-8)', () => {
  async function openRemove(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: 'Remove Bob' }));
    return screen.getByRole('dialog');
  }

  it('names the member in the dialog; Escape sends nothing and focus returns to Remove', async () => {
    const { user } = await openMembers();
    const button = screen.getByRole('button', { name: 'Remove Bob' });

    const dialog = await openRemove(user);
    expect(within(dialog).getByRole('heading', { name: 'Remove Bob?' })).toBeInTheDocument();
    expect(dialog).toHaveAccessibleDescription('Bob loses access to this workspace at once.');
    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(requestsTo(fetchMock, removeKey(BOB_ID))).toBe(0);
    expect(button).toHaveFocus();
  });

  it('sends nothing for Cancel and returns focus to Remove', async () => {
    const { user } = await openMembers();
    const button = screen.getByRole('button', { name: 'Remove Bob' });

    await user.click(button);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(requestsTo(fetchMock, removeKey(BOB_ID))).toBe(0);
    expect(button).toHaveFocus();
  });

  it('removes once, drops the row, invalidates the queries, focuses the heading and announces it', async () => {
    const { user, queryClient } = await openMembers();
    const invalidated: unknown[] = [];
    const original = queryClient.invalidateQueries.bind(queryClient);
    queryClient.invalidateQueries = ((filters: { queryKey: unknown }) => {
      invalidated.push(filters.queryKey);
      return original(filters as never);
    }) as typeof queryClient.invalidateQueries;

    const dialog = await openRemove(user);
    await user.click(within(dialog).getByRole('button', { name: 'Remove member' }));

    await waitFor(() => expect(status()).toHaveTextContent('Bob was removed.'));
    expect(requestsTo(fetchMock, removeKey(BOB_ID))).toBe(1);
    expect(screen.queryByText('bob@example.com')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(invalidated).toEqual(
      expect.arrayContaining([['members', ACME_ID], ['workspace', ACME_ID], ['workspaces']]),
    );
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1, name: 'Members' })).toHaveFocus(),
    );
  });

  it('closes the dialog on 404 member_not_found, shows the message and refetches', async () => {
    const { user } = await openMembers({
      routes: { [removeKey(BOB_ID)]: () => apiErrorResponse(404, 'member_not_found') },
    });

    const dialog = await openRemove(user);
    await user.click(within(dialog).getByRole('button', { name: 'Remove member' }));

    expect(await screen.findByText('This person is no longer a member.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(requestsTo(fetchMock, MEMBERS)).toBe(2));
    expect(notice()).toBeEmptyDOMElement();
  });

  it.each([
    ['403 cannot_modify_owner', () => apiErrorResponse(403, 'cannot_modify_owner')],
    ['409 cannot_modify_self', () => apiErrorResponse(409, 'cannot_modify_self')],
  ])('shows "This member cannot be removed." for %s and refetches', async (_label, handler) => {
    const { user } = await openMembers({ routes: { [removeKey(BOB_ID)]: handler } });

    const dialog = await openRemove(user);
    await user.click(within(dialog).getByRole('button', { name: 'Remove member' }));

    expect(await within(dialog).findByText('This member cannot be removed.')).toBeInTheDocument();
    await waitFor(() => expect(requestsTo(fetchMock, MEMBERS)).toBe(2));
    expect(notice()).toBeEmptyDOMElement();
  });

  it('shows the generic message in the open dialog on another failure', async () => {
    const { user } = await openMembers({
      routes: { [removeKey(BOB_ID)]: () => apiErrorResponse(500, 'internal_error') },
    });

    const dialog = await openRemove(user);
    await user.click(within(dialog).getByRole('button', { name: 'Remove member' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Something went wrong. Try again.',
    );
    expect(dialog).toHaveAttribute('open');
    expect(screen.getByText('bob@example.com')).toBeInTheDocument();
  });
});

describe('Members page: leave (AC-9)', () => {
  async function confirmLeave(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: 'Leave workspace' }));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Leave workspace' }));
    return dialog;
  }

  it('names the workspace; Escape sends nothing', async () => {
    const { user } = await openMembers({ role: 'editor' });

    await user.click(screen.getByRole('button', { name: 'Leave workspace' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Leave Acme?' })).toBeInTheDocument();
    expect(dialog).toHaveAccessibleDescription(
      'You lose access to Acme until someone invites you again.',
    );
    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(requestsTo(fetchMock, LEAVE)).toBe(0);
  });

  it('sends nothing for Cancel and returns focus to Leave workspace', async () => {
    const { user } = await openMembers({ role: 'editor' });
    const opener = screen.getByRole('button', { name: 'Leave workspace' });

    await user.click(opener);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(requestsTo(fetchMock, LEAVE)).toBe(0);
    expect(opener).toHaveFocus();
  });

  it('leaves once, replaces the location with /w, drops the caches and shows no notice', async () => {
    localStorage.setItem(LAST_WORKSPACE_KEY, ACME_ID);
    const { user, router, queryClient } = await openMembers({ role: 'editor' });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    await confirmLeave(user);
    // Once the workspace is gone from the list, /w opens the personal one.
    state.workspace = workspace({ role: 'editor' });

    await waitFor(() => expect(router.state.location.pathname).toBe(`/w/${PERSONAL_ID}`));
    expect(requestsTo(fetchMock, LEAVE)).toBe(1);
    expect(localStorage.getItem(LAST_WORKSPACE_KEY)).toBeNull();
    expect(queryClient.getQueryData(['workspace', ACME_ID])).toBeUndefined();
    expect(queryClient.getQueryData(['members', ACME_ID])).toBeUndefined();
    expect(queryClient.getQueryData(['invitations', ACME_ID])).toBeUndefined();
    expect(requestsTo(fetchMock, ACME)).toBe(1);
    expect(screen.queryByText('Your access to this workspace changed.')).not.toBeInTheDocument();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: QUERY_KEYS.workspaces });
    // A replace leaves no entry to go back to: going back must not reopen the left workspace.
    await act(() => router.navigate(-1));
    expect(router.state.location.pathname).toBe(`/w/${PERSONAL_ID}`);
  });

  it('sends one request when Confirm is pressed twice', async () => {
    const { user } = await openMembers({ role: 'editor' });

    await user.click(screen.getByRole('button', { name: 'Leave workspace' }));
    await user.dblClick(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Leave workspace' }),
    );

    await waitFor(() => expect(requestsTo(fetchMock, LEAVE)).toBe(1));
  });

  it('closes the dialog and shows the owner text when the caller became owner meanwhile', async () => {
    const { user } = await openMembers({
      role: 'admin',
      routes: { [LEAVE]: () => apiErrorResponse(409, 'owner_cannot_leave') },
    });

    await confirmLeave(user);

    expect(
      await screen.findByText(/As the owner you cannot leave this workspace/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(requestsTo(fetchMock, ACME)).toBe(2));
    await waitFor(() =>
      expect(screen.getByText(/As the owner you cannot leave this workspace/)).toHaveFocus(),
    );
  });

  it('shows the generic message in the dialog and navigates nowhere on another failure', async () => {
    const { user, router } = await openMembers({
      role: 'viewer',
      routes: { [LEAVE]: () => apiErrorResponse(500, 'internal_error') },
    });

    const dialog = await confirmLeave(user);

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Something went wrong. Try again.',
    );
    expect(dialog).toHaveAttribute('open');
    expect(router.state.location.pathname).toBe(MEMBERS_PATH);
  });
});

describe('Members page: access changes (AC-10)', () => {
  it('shows the notice, closes the dialog and shows the viewer view after a demotion', async () => {
    const { user } = await openMembers({
      role: 'admin',
      routes: { [roleKey(BOB_ID)]: () => apiErrorResponse(403, 'forbidden') },
    });
    await user.selectOptions(screen.getByLabelText('Role for Bob'), 'viewer');
    state.workspace = workspace({ role: 'viewer' });

    await user.click(
      within(rowOf('bob@example.com')).getByRole('button', { name: 'Change role for Bob' }),
    );

    await waitFor(() =>
      expect(notice()).toHaveTextContent('Your access to this workspace changed.'),
    );
    await waitFor(() => expect(screen.queryByLabelText('Role for Bob')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Send invitation' })).not.toBeInTheDocument();
    expect(requestsTo(fetchMock, INVITATIONS)).toBe(1);
    await waitFor(() => expect(requestsTo(fetchMock, MEMBERS)).toBeGreaterThan(1));
  });

  it('reports a refused invitations list once: notice, then the viewer view and no second request', async () => {
    await openMembers({
      role: 'admin',
      routes: {
        [INVITATIONS]: () => {
          state.workspace = workspace({ role: 'viewer' });
          return apiErrorResponse(403, 'forbidden');
        },
      },
    });

    await waitFor(() =>
      expect(notice()).toHaveTextContent('Your access to this workspace changed.'),
    );
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Send invitation' })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('button', { name: 'Leave workspace' })).toBeInTheDocument();
    await waitFor(() => expect(requestsTo(fetchMock, ACME)).toBe(2));
    await settle();
    expect(requestsTo(fetchMock, ACME)).toBe(2);
    expect(requestsTo(fetchMock, INVITATIONS)).toBe(1);
  });

  it.each([
    ['403 forbidden', () => apiErrorResponse(403, 'forbidden')],
    ['404 workspace_not_found', () => apiErrorResponse(404, 'workspace_not_found')],
  ])('shows the notice once when the members list answers %s', async (_label, handler) => {
    install({ role: 'viewer', routes: { [MEMBERS]: handler } });
    renderApp(MEMBERS_PATH);

    await waitFor(() =>
      expect(notice()).toHaveTextContent('Your access to this workspace changed.'),
    );
    await waitFor(() => expect(requestsTo(fetchMock, ACME)).toBe(2));
    await settle();
    // One refetch of the workspace for the one report: a repeating report would keep adding requests.
    expect(requestsTo(fetchMock, ACME)).toBe(2);
    expect(requestsTo(fetchMock, MEMBERS)).toBe(1);
  });

  it('asks for a members list that failed with a server error again when the page is opened again', async () => {
    let failing = true;
    const { user } = await openMembers({
      routes: {
        [MEMBERS]: () =>
          failing
            ? apiErrorResponse(500, 'internal_error')
            : jsonResponse(200, { members: state.members }),
      },
    });
    await screen.findByText('We could not load the members.');
    failing = false;

    await user.click(screen.getByRole('link', { name: 'Library' }));
    await user.click(await screen.findByRole('link', { name: 'Members' }));

    expect(await screen.findByText('dan@example.com')).toBeInTheDocument();
    expect(requestsTo(fetchMock, MEMBERS)).toBe(2);
  });

  it('drops an open dialog when an access change is reported', async () => {
    const { user } = await openMembers({
      role: 'admin',
      routes: { [removeKey(BOB_ID)]: () => apiErrorResponse(403, 'forbidden') },
    });

    await user.click(screen.getByRole('button', { name: 'Remove Bob' }));
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove member' }),
    );

    await waitFor(() =>
      expect(notice()).toHaveTextContent('Your access to this workspace changed.'),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it.each([
    [
      '403 cannot_modify_owner',
      roleKey(BOB_ID),
      () => apiErrorResponse(403, 'cannot_modify_owner'),
    ],
    ['404 member_not_found', roleKey(BOB_ID), () => apiErrorResponse(404, 'member_not_found')],
    ['409 cannot_modify_self', roleKey(BOB_ID), () => apiErrorResponse(409, 'cannot_modify_self')],
    ['429 rate_limited', roleKey(BOB_ID), () => apiErrorResponse(429, 'rate_limited')],
    [
      '404 invitation_not_found',
      resendKey(INVITATION_1),
      () => apiErrorResponse(404, 'invitation_not_found'),
    ],
    ['409 already_member', INVITE, () => apiErrorResponse(409, 'already_member')],
  ])('does not raise the notice for %s', async (_label, key, handler) => {
    const { user } = await openMembers({ routes: { [key]: handler } });

    if (key === INVITE) {
      await sendInvite(user);
    } else if (key === resendKey(INVITATION_1)) {
      await user.click(
        screen.getByRole('button', { name: 'Resend the invitation to newbie@example.com' }),
      );
    } else {
      await user.selectOptions(screen.getByLabelText('Role for Bob'), 'viewer');
      await user.click(
        within(rowOf('bob@example.com')).getByRole('button', { name: 'Change role for Bob' }),
      );
    }

    await waitFor(() => expect(screen.getAllByRole('alert').length).toBeGreaterThan(0));
    expect(notice()).toBeEmptyDOMElement();
  });
});

describe('Members page: accessibility (AC-19)', () => {
  const rules = { rules: { 'color-contrast': { enabled: false } } };

  it('has no violation for the owner with the remove dialog open', async () => {
    const { user } = await openMembers();
    await user.click(screen.getByRole('button', { name: 'Remove Bob' }));

    const result = await axe.run(document.body, rules);

    expect(result.violations).toEqual([]);
  });

  it.each(['owner', 'viewer'] as const)('has no violation for the %s view', async (role) => {
    await openMembers({ role });
    expect((await axe.run(document.body, rules)).violations).toEqual([]);
  });
});
