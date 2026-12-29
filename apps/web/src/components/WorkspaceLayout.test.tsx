import { act, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QUERY_KEYS } from '../constants/queryKeys';
import { useWorkspace, useWorkspaceAccess } from '../hooks/useWorkspace';
import {
  apiErrorResponse,
  installFetch,
  pending,
  requestsTo,
  signedInAs,
  signedOut,
} from '../test/fetchMock';
import { listPath, pageResponse } from '../test/presentationFixtures';
import { renderApp } from '../test/renderApp';
import { createRoutes } from '../routes';
import { RequireAuth } from './RequireAuth';
import { WorkspaceLayout } from './WorkspaceLayout';
import {
  ACME_ID,
  LAST_WORKSPACE_KEY,
  OTHER_ID,
  PERSONAL_ID,
  personal,
  workspace,
  workspaceResponse,
} from '../test/workspaceFixtures';

const ACME = `GET /api/workspaces/${ACME_ID}`;

function install(routes: Parameters<typeof installFetch>[0] = {}) {
  return installFetch({
    'GET /api/me': signedInAs('Ada'),
    [ACME]: workspaceResponse(workspace()),
    [`GET /api/workspaces/${PERSONAL_ID}`]: workspaceResponse(personal),
    [`GET ${listPath(ACME_ID)}`]: pageResponse([]),
    [`GET ${listPath(PERSONAL_ID)}`]: pageResponse([]),
    ...routes,
  });
}

function nav() {
  return screen.getByRole('navigation', { name: 'Workspace' });
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('WorkspaceLayout', () => {
  it('loads the workspace once, shows its name and navigation and remembers it', async () => {
    const fetchMock = install();
    renderApp(`/w/${ACME_ID}`);

    const home = await within(
      await screen.findByRole('navigation', { name: 'Workspace' }),
    ).findByRole('link', { name: 'Library' });

    expect(home).toHaveAttribute('aria-current', 'page');
    expect(home).toHaveAttribute('href', `/w/${ACME_ID}`);
    expect(
      within(nav())
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Library', 'Archive', 'Members', 'Settings']);
    expect(within(nav()).getByRole('link', { name: 'Archive' })).toHaveAttribute(
      'href',
      `/w/${ACME_ID}/archive`,
    );
    expect(within(nav()).getByRole('link', { name: 'Members' })).toHaveAttribute(
      'href',
      `/w/${ACME_ID}/members`,
    );
    expect(within(nav()).getByRole('link', { name: 'Members' })).not.toHaveAttribute(
      'aria-current',
    );
    expect(within(nav()).getByRole('link', { name: 'Settings' })).toHaveAttribute(
      'href',
      `/w/${ACME_ID}/settings`,
    );
    expect(within(nav()).getByRole('link', { name: 'Settings' })).not.toHaveAttribute(
      'aria-current',
    );
    expect(requestsTo(fetchMock, ACME)).toBe(1);
    expect(localStorage.getItem(LAST_WORKSPACE_KEY)).toBe(ACME_ID);
    // The switcher reads the same query: its button shows the name without a second request.
    expect(
      within(screen.getByRole('banner')).getByRole('button', { name: 'Acme' }),
    ).toBeInTheDocument();
  });

  it('marks Settings as the current page on the settings route', async () => {
    install();
    renderApp(`/w/${ACME_ID}/settings`);

    const settings = await within(
      await screen.findByRole('navigation', { name: 'Workspace' }),
    ).findByRole('link', { name: 'Settings' });

    expect(settings).toHaveAttribute('aria-current', 'page');
    expect(within(nav()).getByRole('link', { name: 'Library' })).not.toHaveAttribute(
      'aria-current',
    );
  });

  it('shows the translated Personal label, never the stored name, and no Settings entry', async () => {
    install();
    renderApp(`/w/${PERSONAL_ID}`);

    await screen.findByRole('navigation', { name: 'Workspace' });

    expect(screen.getAllByText('Personal').length).toBeGreaterThan(0);
    expect(screen.queryByText('Ada personal')).not.toBeInTheDocument();
    expect(within(nav()).queryByRole('link', { name: 'Settings' })).not.toBeInTheDocument();
    expect(within(nav()).queryByRole('link', { name: 'Members' })).not.toBeInTheDocument();
    expect(
      within(nav())
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Library', 'Archive']);
  });

  it('keeps the full 80-character name in the DOM with the wrap class', async () => {
    const name = 'N'.repeat(80);
    install({ [ACME]: workspaceResponse(workspace({ name })) });
    renderApp(`/w/${ACME_ID}`);

    await screen.findByRole('navigation', { name: 'Workspace' });

    const heading = screen.getAllByText(name).find((element) => element.tagName === 'P');
    expect(heading).toHaveClass('text-wrap-anywhere');
    expect(heading).toHaveTextContent(name);
  });

  it('renders a name that looks like HTML as text', async () => {
    const name = '<img src=x onerror=alert(1)>';
    install({ [ACME]: workspaceResponse(workspace({ name })) });
    renderApp(`/w/${ACME_ID}`);

    await screen.findByRole('navigation', { name: 'Workspace' });
    expect(screen.getByText(name, { selector: 'p' })).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
  });

  it('shows a loading message while the workspace loads', async () => {
    install({ [ACME]: pending });
    renderApp(`/w/${ACME_ID}`);

    expect(await screen.findByText('Loading workspace...')).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Workspace' })).not.toBeInTheDocument();
  });

  it('shows an error with Try again for a server failure, writes nothing and recovers', async () => {
    let failing = true;
    const fetchMock = install({
      [ACME]: (init) =>
        failing ? apiErrorResponse(503, 'internal_error') : workspaceResponse(workspace())(init),
    });
    const user = userEvent.setup();
    renderApp(`/w/${ACME_ID}`);

    expect(await screen.findByRole('alert')).toHaveTextContent('We could not load this workspace.');
    expect(localStorage.getItem(LAST_WORKSPACE_KEY)).toBeNull();
    failing = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    await screen.findByRole('navigation', { name: 'Workspace' });
    expect(requestsTo(fetchMock, ACME)).toBe(2);
    expect(localStorage.getItem(LAST_WORKSPACE_KEY)).toBe(ACME_ID);
  });

  it('shows the same error for a network failure', async () => {
    install({
      [ACME]: () => {
        throw new TypeError('network');
      },
    });
    renderApp(`/w/${ACME_ID}`);

    expect(await screen.findByRole('alert')).toHaveTextContent('We could not load this workspace.');
  });

  it('sends a signed-out visitor to sign-in with the page as next', async () => {
    installFetch({ 'GET /api/me': signedOut });
    const { router } = renderApp(`/w/${ACME_ID}/settings`);

    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));
    expect(router.state.location.search).toBe(
      `?next=${encodeURIComponent(`/w/${ACME_ID}/settings`)}`,
    );
  });

  it('has no serious accessibility violation', async () => {
    install();
    renderApp(`/w/${ACME_ID}`);
    await screen.findByRole('navigation', { name: 'Workspace' });

    const result = await axe.run(document.body, {
      rules: { 'color-contrast': { enabled: false } },
    });

    expect(result.violations).toEqual([]);
  });
});

describe('WorkspaceLayout not found', () => {
  it.each([
    ['the home page', `/w/${OTHER_ID}`, OTHER_ID],
    ['the settings page', `/w/${OTHER_ID}/settings`, OTHER_ID],
    ['the members page', `/w/${OTHER_ID}/members`, OTHER_ID],
    ['a malformed id', '/w/abc', 'abc'],
  ])('shows the workspace not-found page for %s', async (_label, path, id) => {
    localStorage.setItem(LAST_WORKSPACE_KEY, id);
    install({ [`GET /api/workspaces/${id}`]: () => apiErrorResponse(404, 'workspace_not_found') });
    renderApp(path);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Workspace not found' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to your workspaces' })).toHaveAttribute(
      'href',
      '/w',
    );
    expect(screen.queryByRole('navigation', { name: 'Workspace' })).not.toBeInTheDocument();
    expect(document.title).toBe('Workspace not found - Synapse');
    expect(localStorage.getItem(LAST_WORKSPACE_KEY)).toBeNull();
    // The first load of a workspace the host never had shows no access notice.
    expect(screen.queryByText('Your access to this workspace changed.')).not.toBeInTheDocument();
  });

  it('shows the not-found page with the notice when the loaded workspace answers 404 later', async () => {
    let gone = false;
    install({
      [ACME]: () =>
        gone
          ? apiErrorResponse(404, 'workspace_not_found')
          : workspaceResponse(workspace())(undefined),
    });
    const { queryClient } = renderApp(`/w/${ACME_ID}`);
    await screen.findByRole('navigation', { name: 'Workspace' });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    gone = true;

    await act(() => queryClient.invalidateQueries({ queryKey: QUERY_KEYS.workspace(ACME_ID) }));

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Workspace not found' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Your access to this workspace changed.')).toBeInTheDocument();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: QUERY_KEYS.workspaces });
  });

  it('keeps the remembered id of another workspace', async () => {
    localStorage.setItem(LAST_WORKSPACE_KEY, ACME_ID);
    install({
      [`GET /api/workspaces/${OTHER_ID}`]: () => apiErrorResponse(404, 'workspace_not_found'),
    });
    renderApp(`/w/${OTHER_ID}`);

    await screen.findByRole('heading', { level: 1, name: 'Workspace not found' });

    expect(localStorage.getItem(LAST_WORKSPACE_KEY)).toBe(ACME_ID);
  });

  it('shows the page-not-found content below a workspace the host belongs to', async () => {
    const fetchMock = install();
    renderApp(`/w/${ACME_ID}/unknown`);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Page not found' }),
    ).toBeInTheDocument();
    expect(screen.getByText('We could not find that page.')).toBeInTheDocument();
    expect(
      within(nav())
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Library', 'Archive', 'Members', 'Settings']);
    expect(within(nav()).queryByRole('link', { current: 'page' })).not.toBeInTheDocument();
    expect(requestsTo(fetchMock, ACME)).toBe(1);
    expect(screen.queryByText('Workspace not found')).not.toBeInTheDocument();
  });
});

function Probe() {
  const { role, can, workspace: current } = useWorkspace();
  return (
    <p>{`${role}|${current.id}|rename:${can('workspace.rename')}|manage:${can('members.manage')}`}</p>
  );
}

describe('useWorkspace', () => {
  it.each([
    ['owner', ACME_ID, 'owner|%ID%|rename:true|manage:true'],
    ['admin', ACME_ID, 'admin|%ID%|rename:false|manage:true'],
    ['viewer', ACME_ID, 'viewer|%ID%|rename:false|manage:false'],
  ] as const)('returns the role and can() for %s', async (role, id, expected) => {
    install({ [ACME]: workspaceResponse(workspace({ role })) });
    renderApp(
      `/w/${id}`,
      createRoutes([
        {
          path: '/w/:workspaceId',
          element: (
            <RequireAuth>
              <WorkspaceLayout />
            </RequireAuth>
          ),
          children: [{ index: true, element: <Probe /> }],
        },
      ]),
    );

    expect(await screen.findByText(expected.replace('%ID%', id))).toBeInTheDocument();
  });

  it('returns can() for the kind: a personal owner cannot rename', async () => {
    install();
    renderApp(
      `/w/${PERSONAL_ID}`,
      createRoutes([
        {
          path: '/w/:workspaceId',
          element: (
            <RequireAuth>
              <WorkspaceLayout />
            </RequireAuth>
          ),
          children: [{ index: true, element: <Probe /> }],
        },
      ]),
    );

    expect(
      await screen.findByText(`owner|${PERSONAL_ID}|rename:false|manage:false`),
    ).toBeInTheDocument();
  });

  it('throws outside the layout', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    expect(() => renderHook(() => useWorkspace())).toThrow(/WorkspaceLayout/);
    expect(() => renderHook(() => useWorkspaceAccess())).toThrow(/WorkspaceLayout/);
  });
});

describe('side menu', () => {
  const toggle = (name: string) => screen.findByRole('button', { name });
  const PRESENTATION_ID = '0197f0a0-0000-7000-8000-0000000000aa';

  it('starts open on the library and can be collapsed', async () => {
    install();
    renderApp(`/w/${ACME_ID}`);
    const user = userEvent.setup();

    const collapse = await toggle('Collapse menu');
    expect(collapse).toHaveAttribute('aria-expanded', 'true');
    await user.click(collapse);

    expect(await toggle('Expand menu')).toHaveAttribute('aria-expanded', 'false');
    expect(within(nav()).getByRole('link', { name: 'Library' })).toBeInTheDocument();
  });

  it('starts collapsed in the editor and keeps the choice of the other pages', async () => {
    install();
    const { router } = renderApp(`/w/${ACME_ID}/p/${PRESENTATION_ID}`);
    expect(await toggle('Expand menu')).toBeInTheDocument();

    await act(() => router.navigate(`/w/${ACME_ID}`));

    expect(await toggle('Collapse menu')).toBeInTheDocument();
  });

  it('is absent outside a workspace', async () => {
    install();
    renderApp('/');

    await screen.findByRole('button', { name: 'Ada' });
    expect(screen.queryByRole('button', { name: 'Collapse menu' })).not.toBeInTheDocument();
  });

  it('asks the server for no list of its own', async () => {
    const fetchMock = install();
    renderApp(`/w/${ACME_ID}/settings`);

    await screen.findByRole('navigation', { name: 'Workspace' });
    expect(requestsTo(fetchMock, `GET ${listPath(ACME_ID)}`)).toBe(0);
    expect(within(nav()).queryByText('Recent')).not.toBeInTheDocument();
  });
});
