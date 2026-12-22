import { screen, waitFor, within } from '@testing-library/react';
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
  ok,
  pending,
  requestsTo,
  signedInPerson,
  signedOut,
  type Handler,
} from '../test/fetchMock';
import { renderApp } from '../test/renderApp';
import { ACME_ID, PERSONAL_ID, TOKEN, personal, workspace } from '../test/workspaceFixtures';

const PREVIEW = `GET /api/invitations/${TOKEN}`;
const ACCEPT = 'POST /api/invitations/accept';
const DECLINE = 'POST /api/invitations/decline';
const SIGN_OUT = 'POST /api/auth/sign-out';
const RESEND = 'POST /api/auth/send-verification-email';
const PATH = `/invite/${TOKEN}`;
const EXPIRES = '2030-02-15T12:00:00.000Z';
const INVITED = { userId: 'u-1', email: 'invited@example.com', displayName: 'Invitee' };
const OTHER = { userId: 'u-2', email: 'ada@example.com', displayName: 'Ada' };

const previewBody = {
  workspaceName: 'Acme',
  inviterName: 'Ada',
  role: 'editor',
  email: 'invited@example.com',
  expiresAt: EXPIRES,
};

let fetchMock: Mock<typeof fetch>;
/** Who `GET /api/me` answers for; `null` is signed out. Changed by the sign-out and refetch tests. */
let session: typeof INVITED | null;

function install(routes: Record<string, Handler> = {}, who: typeof INVITED | null = INVITED) {
  session = who;
  fetchMock = installFetch({
    'GET /api/me': (init) => (session ? signedInPerson(session)(init) : signedOut(init)),
    [PREVIEW]: () => jsonResponse(200, previewBody),
    'GET /api/workspaces': () => jsonResponse(200, { workspaces: [personal, workspace()] }),
    [`GET /api/workspaces/${ACME_ID}`]: () => jsonResponse(200, { workspace: workspace() }),
    [`GET /api/workspaces/${PERSONAL_ID}`]: () => jsonResponse(200, { workspace: personal }),
    ...routes,
  });
}

async function openInvite(
  routes: Record<string, Handler> = {},
  who = INVITED as typeof INVITED | null,
) {
  install(routes, who);
  const user = userEvent.setup();
  const rendered = renderApp(PATH);
  await screen.findByRole('heading', { level: 1 });
  await waitFor(() => expect(screen.queryByText(/^Loading/)).not.toBeInTheDocument());
  return { user, ...rendered };
}

beforeEach(() => {
  localStorage.clear();
});

describe('AcceptInvitationPage: preview (AC-11)', () => {
  it('requests the preview once and shows the workspace, inviter, role, email and expiry', async () => {
    await openInvite({}, null);

    expect(screen.getByRole('heading', { level: 1, name: 'Join Acme' })).toBeInTheDocument();
    expect(screen.getByText('Ada invited you to join as Editor.')).toBeInTheDocument();
    expect(screen.getByText('Invited email: invited@example.com')).toBeInTheDocument();
    expect(
      screen.getByText(i18n.t('invitation.expires', { date: new Date(EXPIRES) })),
    ).toBeInTheDocument();
    expect(requestsTo(fetchMock, PREVIEW)).toBe(1);
  });

  it('uses a fixed title that never holds the token', async () => {
    await openInvite({}, null);

    expect(document.title).toBe('Workspace invitation - Synapse');
    expect(document.title).not.toContain(TOKEN);
  });

  it('words the invitation without an inviter', async () => {
    await openInvite(
      { [PREVIEW]: () => jsonResponse(200, { ...previewBody, inviterName: null }) },
      null,
    );

    expect(screen.getByText('You are invited to join as Editor.')).toBeInTheDocument();
  });

  it.each([
    ['42 characters', 'T'.repeat(42)],
    ['44 characters', 'T'.repeat(44)],
    ['a plus sign', `${'T'.repeat(42)}+`],
    ['a slash', `${'T'.repeat(42)}%2F`],
    ['an equals sign', `${'T'.repeat(42)}=`],
  ])('shows the invalid page and sends no request for a token with %s', async (_label, token) => {
    install({}, null);
    renderApp(`/invite/${token}`);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'This invitation link is not valid' }),
    ).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.filter(([input]) => String(input).includes('/api/invitations')),
    ).toEqual([]);
  });

  it('shows a loading message while the preview loads', async () => {
    install({ [PREVIEW]: pending }, null);
    renderApp(PATH);

    expect(await screen.findByText('Loading the invitation...')).toBeInTheDocument();
  });

  it.each([
    [
      'a network failure',
      () => Promise.reject(new Error('offline')),
      'We could not load this invitation.',
    ],
    ['500', () => apiErrorResponse(500, 'internal_error'), 'We could not load this invitation.'],
    [
      '429',
      () => apiErrorResponse(429, 'rate_limited'),
      'Too many requests. Wait a minute and try again.',
    ],
  ])(
    'shows an error with Try again after %s and recovers on retry',
    async (_label, handler, message) => {
      let failing = true;
      install(
        {
          [PREVIEW]: () => (failing ? (handler() as Response) : jsonResponse(200, previewBody)),
        },
        null,
      );
      const user = userEvent.setup();
      renderApp(PATH);

      expect(await screen.findByText(message)).toBeInTheDocument();
      failing = false;
      await user.click(screen.getByRole('button', { name: 'Try again' }));

      expect(
        await screen.findByRole('heading', { level: 1, name: 'Join Acme' }),
      ).toBeInTheDocument();
      expect(requestsTo(fetchMock, PREVIEW)).toBe(2);
    },
  );
});

describe('AcceptInvitationPage: invalid link (AC-16)', () => {
  const GONE = { [PREVIEW]: () => apiErrorResponse(404, 'invitation_not_found') };

  it('shows the explanation and no workspace, inviter or email, with a home link when signed out', async () => {
    await openInvite(GONE, null);

    expect(
      screen.getByRole('heading', { level: 1, name: 'This invitation link is not valid' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/It may have expired, been used/)).toBeInTheDocument();
    expect(screen.queryByText(/Acme|Ada|invited@example.com/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to the home page' })).toHaveAttribute('href', '/');
  });

  it('links to /w when signed in', async () => {
    await openInvite(GONE);

    expect(await screen.findByRole('link', { name: 'Go to your workspaces' })).toHaveAttribute(
      'href',
      '/w',
    );
  });

  it('does not retry a 404', async () => {
    await openInvite(GONE, null);

    expect(requestsTo(fetchMock, PREVIEW)).toBe(1);
  });
});

describe('AcceptInvitationPage: signed out (AC-12)', () => {
  it('offers Sign in and Create account with next in the URL and the email in state only', async () => {
    const { user, router } = await openInvite({}, null);
    const main = within(screen.getByRole('main'));
    const signIn = main.getByRole('link', { name: 'Sign in' });

    expect(signIn).toHaveAttribute('href', `/signin?next=%2Finvite%2F${TOKEN}`);
    expect(main.getByRole('link', { name: 'Create account' })).toHaveAttribute(
      'href',
      `/signup?next=%2Finvite%2F${TOKEN}`,
    );
    expect(screen.getByRole('button', { name: 'Decline' })).toBeInTheDocument();
    await user.click(signIn);

    await screen.findByRole('heading', { level: 1, name: 'Sign in' });
    expect(router.state.location.state).toEqual({ email: 'invited@example.com' });
    expect(router.state.location.search).not.toContain('invited');
    expect(screen.getByLabelText('Email')).toHaveValue('invited@example.com');
  });

  it('keeps next and the email state on the Create account link', async () => {
    const { user, router } = await openInvite({}, null);

    await user.click(
      within(screen.getByRole('main')).getByRole('link', { name: 'Create account' }),
    );

    await screen.findByRole('heading', { level: 1, name: 'Create an account' });
    expect(router.state.location.search).toBe(`?next=${encodeURIComponent(PATH)}`);
    expect(router.state.location.state).toEqual({ email: 'invited@example.com' });
    expect(screen.getByLabelText('Email')).toHaveValue('invited@example.com');
  });

  it('shows no action while the session is loading', async () => {
    install({ 'GET /api/me': pending });
    renderApp(PATH);

    await screen.findByRole('heading', { level: 1, name: 'Join Acme' });

    expect(
      screen.queryByRole('button', { name: /Join workspace|Decline/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Create account' })).not.toBeInTheDocument();
    expect(
      within(screen.getByRole('main')).queryByRole('link', { name: 'Sign in' }),
    ).not.toBeInTheDocument();
  });

  it('declines after a confirmation that names the workspace, then shows the result and a home link', async () => {
    const { user } = await openInvite(
      { [DECLINE]: () => new Response(null, { status: 204 }) },
      null,
    );

    await user.click(screen.getByRole('button', { name: 'Decline' }));
    const dialog = screen.getByRole('dialog');
    expect(
      within(dialog).getByRole('heading', { name: 'Decline the invitation to Acme?' }),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Decline invitation' }));

    expect(await screen.findByText('You declined the invitation to Acme.')).toHaveAttribute(
      'role',
      'status',
    );
    expect(bodiesSentTo(fetchMock, DECLINE)).toEqual([{ token: TOKEN }]);
    expect(screen.getByRole('link', { name: 'Go to the home page' })).toHaveAttribute('href', '/');
    expect(screen.queryByRole('button', { name: 'Decline' })).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByText('You declined the invitation to Acme.')).toHaveFocus(),
    );
  });

  it('sends nothing for Cancel or Escape and returns focus to Decline', async () => {
    const { user } = await openInvite({}, null);
    const decline = screen.getByRole('button', { name: 'Decline' });

    await user.click(decline);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(decline);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(requestsTo(fetchMock, DECLINE)).toBe(0);
    expect(decline).toHaveFocus();
  });

  it('shows the invalid page when the decline finds the invitation gone', async () => {
    const { user } = await openInvite(
      { [DECLINE]: () => apiErrorResponse(404, 'invitation_not_found') },
      null,
    );

    await user.click(screen.getByRole('button', { name: 'Decline' }));
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Decline invitation' }),
    );

    expect(
      await screen.findByRole('heading', { level: 1, name: 'This invitation link is not valid' }),
    ).toBeInTheDocument();
  });

  it('keeps the dialog open with the generic message when the decline fails', async () => {
    const { user } = await openInvite(
      { [DECLINE]: () => apiErrorResponse(500, 'internal_error') },
      null,
    );

    await user.click(screen.getByRole('button', { name: 'Decline' }));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Decline invitation' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Something went wrong. Try again.',
    );
    expect(dialog).toHaveAttribute('open');
  });

  it('shows the invitation rate message when the decline is limited', async () => {
    const { user } = await openInvite(
      { [DECLINE]: () => apiErrorResponse(429, 'rate_limited') },
      null,
    );

    await user.click(screen.getByRole('button', { name: 'Decline' }));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Decline invitation' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Too many requests. Wait a minute and try again.',
    );
  });
});

describe('AcceptInvitationPage: join (AC-15)', () => {
  it('shows Join and Decline when the emails match ignoring case', async () => {
    await openInvite({
      [PREVIEW]: () => jsonResponse(200, { ...previewBody, email: 'Invited@Example.com' }),
    });

    expect(screen.getByRole('button', { name: 'Join workspace' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Decline' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Create account' })).not.toBeInTheDocument();
  });

  it('accepts once on a double press and replaces the location with the workspace', async () => {
    const { user, router, queryClient } = await openInvite({
      [ACCEPT]: () => jsonResponse(200, { workspaceId: ACME_ID }),
    });

    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    await user.dblClick(screen.getByRole('button', { name: 'Join workspace' }));

    await waitFor(() => expect(router.state.location.pathname).toBe(`/w/${ACME_ID}`));
    expect(bodiesSentTo(fetchMock, ACCEPT)).toEqual([{ token: TOKEN }]);
    expect(router.state.historyAction).toBe('REPLACE');
    expect(queryClient.getQueryData(QUERY_KEYS.invitation(TOKEN))).toBeUndefined();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: QUERY_KEYS.workspaces });
    expect(requestsTo(fetchMock, PREVIEW)).toBe(1);
  });

  it('shows the invalid page after 404 invitation_not_found and navigates nowhere', async () => {
    const { user, router } = await openInvite({
      [ACCEPT]: () => apiErrorResponse(404, 'invitation_not_found'),
    });

    await user.click(screen.getByRole('button', { name: 'Join workspace' }));

    expect(
      await screen.findByRole('heading', { level: 1, name: 'This invitation link is not valid' }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(PATH);
  });

  it('refetches the session on 403 invitation_email_mismatch and shows the other-email view', async () => {
    const { user } = await openInvite({
      [ACCEPT]: () => {
        session = OTHER;
        return apiErrorResponse(403, 'invitation_email_mismatch');
      },
    });

    await user.click(screen.getByRole('button', { name: 'Join workspace' }));

    expect(
      await screen.findByText(
        'This invitation was sent to invited@example.com. You are signed in as ada@example.com.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Join workspace' })).not.toBeInTheDocument();
  });

  it('asks to verify the email on 403 email_not_verified and resends with the invitation callback', async () => {
    const { user, router } = await openInvite({
      [ACCEPT]: () => apiErrorResponse(403, 'email_not_verified'),
      [RESEND]: ok,
    });

    await user.click(screen.getByRole('button', { name: 'Join workspace' }));

    expect(
      await screen.findByText('Verify your email address before you join.'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Send another link' }));
    await screen.findByText('If this address needs verifying, we sent a new link.');
    expect(bodiesSentTo(fetchMock, RESEND)).toEqual([
      { email: 'invited@example.com', callbackURL: `/verify-email?next=%2Finvite%2F${TOKEN}` },
    ]);
    expect(router.state.location.pathname).toBe(PATH);
  });

  it('shows the rate message on 429', async () => {
    const { user, router } = await openInvite({
      [ACCEPT]: () => apiErrorResponse(429, 'rate_limited'),
    });

    await user.click(screen.getByRole('button', { name: 'Join workspace' }));

    expect(
      await screen.findByText('Too many requests. Wait a minute and try again.'),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(PATH);
  });

  it('refetches the session on 401 and shows the signed-out view', async () => {
    const { user } = await openInvite({
      [ACCEPT]: () => {
        session = null;
        return apiErrorResponse(401, 'unauthenticated');
      },
    });

    await user.click(screen.getByRole('button', { name: 'Join workspace' }));

    expect(await screen.findByRole('link', { name: 'Create account' })).toBeInTheDocument();
    expect(requestsTo(fetchMock, 'GET /api/me')).toBeGreaterThan(1);
  });

  it('shows the generic message on another failure and navigates nowhere', async () => {
    const { user, router } = await openInvite({
      [ACCEPT]: () => apiErrorResponse(500, 'internal_error'),
    });

    await user.click(screen.getByRole('button', { name: 'Join workspace' }));

    expect(await screen.findByText('Something went wrong. Try again.')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(PATH);
  });

  it('declines when signed in and links to /w', async () => {
    const { user } = await openInvite({ [DECLINE]: () => new Response(null, { status: 204 }) });

    await user.click(screen.getByRole('button', { name: 'Decline' }));
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Decline invitation' }),
    );

    expect(await screen.findByRole('link', { name: 'Go to your workspaces' })).toHaveAttribute(
      'href',
      '/w',
    );
  });
});

describe('AcceptInvitationPage: another email (AC-17)', () => {
  it('names both addresses and offers only Sign out', async () => {
    await openInvite({}, OTHER);

    expect(
      screen.getByText(
        'This invitation was sent to invited@example.com. You are signed in as ada@example.com.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Join workspace|Decline/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
  });

  it('signs out, stays on the invitation, refetches the preview and shows the signed-out view', async () => {
    const { user, router } = await openInvite(
      {
        [SIGN_OUT]: () => {
          session = null;
          return jsonResponse(200, {});
        },
      },
      OTHER,
    );

    await user.click(screen.getByRole('button', { name: 'Sign out' }));

    expect(await screen.findByRole('link', { name: 'Create account' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(PATH);
    expect(requestsTo(fetchMock, SIGN_OUT)).toBe(1);
    expect(requestsTo(fetchMock, PREVIEW)).toBe(2);
  });

  it('clears the query cache when signing out', async () => {
    const { user, queryClient } = await openInvite(
      {
        [SIGN_OUT]: () => {
          session = null;
          return jsonResponse(200, {});
        },
      },
      OTHER,
    );
    queryClient.setQueryData(QUERY_KEYS.workspaces, []);

    await user.click(screen.getByRole('button', { name: 'Sign out' }));

    await screen.findByRole('link', { name: 'Create account' });
    expect(queryClient.getQueryData(QUERY_KEYS.workspaces)).toBeUndefined();
  });

  it('sends one sign-out request when Sign out is pressed twice while it runs', async () => {
    let release: (response: Response) => void = () => undefined;
    const { user } = await openInvite(
      {
        [SIGN_OUT]: () =>
          new Promise<Response>((resolve) => {
            release = resolve;
          }),
      },
      OTHER,
    );
    const button = screen.getByRole('button', { name: 'Sign out' });

    await user.click(button);
    await user.click(button);
    session = null;
    release(jsonResponse(200, {}));

    await screen.findByRole('link', { name: 'Create account' });
    expect(requestsTo(fetchMock, SIGN_OUT)).toBe(1);
  });

  it('shows the sign-out error when the request fails', async () => {
    const { user } = await openInvite(
      { [SIGN_OUT]: () => apiErrorResponse(500, 'internal_error') },
      OTHER,
    );

    await user.click(screen.getByRole('button', { name: 'Sign out' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not sign you out. Try again.',
    );
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
  });
});

describe('AcceptInvitationPage: accessibility (AC-19)', () => {
  const rules = { rules: { 'color-contrast': { enabled: false } } };

  it.each([
    ['signed out', null, 'Create account'],
    ['signed in with the invited email', INVITED, 'Join workspace'],
    ['signed in with another email', OTHER, 'Sign out'],
  ])('has no violation %s', async (_label, who, control) => {
    await openInvite({}, who);
    await screen.findByRole(control === 'Create account' ? 'link' : 'button', { name: control });

    expect((await axe.run(document.body, rules)).violations).toEqual([]);
  });

  it('has no violation with the decline dialog open', async () => {
    const { user } = await openInvite({}, null);
    await user.click(screen.getByRole('button', { name: 'Decline' }));

    expect((await axe.run(document.body, rules)).violations).toEqual([]);
  });

  it('has no violation on the invalid page', async () => {
    await openInvite({ [PREVIEW]: () => apiErrorResponse(404, 'invitation_not_found') }, null);

    expect((await axe.run(document.body, rules)).violations).toEqual([]);
  });
});
