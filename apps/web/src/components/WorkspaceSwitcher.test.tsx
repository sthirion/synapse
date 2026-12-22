import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  apiErrorResponse,
  installFetch,
  pending,
  requestsTo,
  signedInAs,
  signedOut,
} from '../test/fetchMock';
import { renderApp } from '../test/renderApp';
import {
  ACME_ID,
  PERSONAL_ID,
  listResponse,
  personal,
  workspace,
  workspaceResponse,
} from '../test/workspaceFixtures';

const LIST = 'GET /api/workspaces';
const OTHER = '44444444-4444-4444-8444-444444444444';

function header() {
  return within(screen.getByRole('banner'));
}

function install(routes: Parameters<typeof installFetch>[0] = {}) {
  return installFetch({
    'GET /api/me': signedInAs('Ada'),
    [LIST]: listResponse(
      personal,
      workspace(),
      workspace({ id: OTHER, name: 'Zeta', role: 'viewer' }),
    ),
    [`GET /api/workspaces/${ACME_ID}`]: workspaceResponse(workspace()),
    ...routes,
  });
}

async function openSwitcher(path = '/join', name: string | RegExp = 'Workspaces') {
  const user = userEvent.setup();
  const rendered = renderApp(path);
  const button = await header().findByRole('button', { name });
  await user.click(button);
  return { user, button, ...rendered };
}

beforeEach(() => {
  install();
});

describe('WorkspaceSwitcher visibility', () => {
  it('is hidden for a signed-out visitor', async () => {
    installFetch({ 'GET /api/me': signedOut });
    renderApp('/join');

    await header().findByRole('link', { name: 'Sign in' });

    expect(header().queryByRole('button', { name: 'Workspaces' })).not.toBeInTheDocument();
  });

  it('is hidden while the session loads', () => {
    installFetch({ 'GET /api/me': pending });
    renderApp('/join');

    expect(header().queryByRole('button', { name: 'Workspaces' })).not.toBeInTheDocument();
  });

  it('comes before the user menu and makes no request while closed', async () => {
    const fetchMock = install();
    renderApp('/join');

    const button = await header().findByRole('button', { name: 'Workspaces' });

    expect(
      button.compareDocumentPosition(header().getByRole('button', { name: 'Ada' })) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(requestsTo(fetchMock, LIST)).toBe(0);
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });

  it('is labelled with the current workspace name on a workspace page', async () => {
    renderApp(`/w/${ACME_ID}/settings`);

    expect(await header().findByRole('button', { name: 'Acme' })).toBeInTheDocument();
  });

  it('keeps the label "Workspaces" while the current workspace is not loaded', async () => {
    install({ [`GET /api/workspaces/${ACME_ID}`]: pending });
    renderApp(`/w/${ACME_ID}`);

    expect(await header().findByRole('button', { name: 'Workspaces' })).toBeInTheDocument();
  });

  it('keeps the label "Workspaces" when the workspace answers 404', async () => {
    install({
      [`GET /api/workspaces/${ACME_ID}`]: () => apiErrorResponse(404, 'workspace_not_found'),
    });
    renderApp(`/w/${ACME_ID}`);

    await screen.findByRole('heading', { level: 1, name: 'Workspace not found' });
    expect(header().getByRole('button', { name: 'Workspaces' })).toBeInTheDocument();
  });
});

describe('WorkspaceSwitcher panel', () => {
  it('lists the workspaces in API order with roles and links, then Create workspace', async () => {
    const fetchMock = install();
    const { button } = await openSwitcher(`/w/${ACME_ID}`, 'Acme');

    const links = await within(
      document.getElementById(button.getAttribute('aria-controls') ?? '') as HTMLElement,
    ).findAllByRole('link');

    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      `/w/${PERSONAL_ID}`,
      `/w/${ACME_ID}`,
      `/w/${OTHER}`,
      '/workspaces/new',
    ]);
    expect(links.map((link) => link.textContent)).toEqual([
      'PersonalOwner',
      'AcmeOwner',
      'ZetaViewer',
      'Create workspace',
    ]);
    expect(links.map((link) => link.getAttribute('aria-current'))).toEqual([
      null,
      'page',
      null,
      null,
    ]);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(requestsTo(fetchMock, LIST)).toBe(1);
  });

  it('is a disclosure, not a menu', async () => {
    const { button } = await openSwitcher();
    await screen.findByRole('link', { name: /Personal/ });

    expect(document.querySelector('[role="menu"], [role="menuitem"]')).toBeNull();
    expect(document.getElementById(button.getAttribute('aria-controls') ?? '')).toBeInTheDocument();
  });

  it('marks the current workspace on its settings page too', async () => {
    await openSwitcher(`/w/${ACME_ID}/settings`, 'Acme');

    expect(await screen.findByRole('link', { name: /^Acme/, current: 'page' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^Zeta/, current: 'page' })).not.toBeInTheDocument();
  });

  it('marks no workspace as current away from workspace pages', async () => {
    await openSwitcher('/join');
    await screen.findByRole('link', { name: /Personal/ });

    expect(screen.queryByRole('link', { current: 'page' })).not.toBeInTheDocument();
  });

  it('shows a loading message and the Create link while the list loads', async () => {
    install({ [LIST]: pending });
    await openSwitcher();

    expect(await screen.findByText('Loading workspaces...')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Create workspace' })).toHaveAttribute(
      'href',
      '/workspaces/new',
    );
  });

  it('shows an error with Try again and the Create link, then recovers on retry', async () => {
    let failing = true;
    install({
      [LIST]: (init) =>
        failing ? apiErrorResponse(500, 'internal_error') : listResponse(personal)(init),
    });
    const { user } = await openSwitcher();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'We could not load your workspaces.',
    );
    expect(screen.getByRole('link', { name: 'Create workspace' })).toBeInTheDocument();
    failing = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByRole('link', { name: /Personal/ })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows a name of 80 characters in full with the wrap class, as text', async () => {
    const long = `<b>${'x'.repeat(77)}`;
    install({
      [LIST]: listResponse(personal, workspace({ name: long })),
      [`GET /api/workspaces/${ACME_ID}`]: workspaceResponse(workspace({ name: long })),
    });
    const { button } = await openSwitcher(`/w/${ACME_ID}`, long);

    const item = await screen.findByRole('link', { name: `${long}Owner` });

    expect(long).toHaveLength(80);
    expect(within(button).getByText(long)).toHaveClass('text-wrap-anywhere');
    expect(within(item).getByText(long)).toHaveClass('text-wrap-anywhere');
    expect(document.querySelector('b')).toBeNull();
  });

  it('has no accessibility violation while open', async () => {
    await openSwitcher();
    await screen.findByRole('link', { name: /Personal/ });

    const result = await axe.run(screen.getByRole('banner'), {
      rules: { 'color-contrast': { enabled: false } },
    });

    expect(result.violations).toEqual([]);
  });
});

describe('WorkspaceSwitcher keyboard and pointer', () => {
  it.each([
    ['Enter', '{Enter}'],
    ['Space', ' '],
  ])('opens with %s on the focused button', async (_label, key) => {
    const user = userEvent.setup();
    renderApp('/join');
    const button = await header().findByRole('button', { name: 'Workspaces' });
    button.focus();

    await user.keyboard(key);

    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(await screen.findByRole('link', { name: 'Create workspace' })).toBeInTheDocument();
  });

  it('moves Tab through each workspace link then Create workspace, and Enter navigates and closes', async () => {
    const { user, button, router } = await openSwitcher();
    await screen.findByRole('link', { name: /Personal/ });

    await user.tab();
    expect(screen.getByRole('link', { name: /^Personal/ })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('link', { name: /^Acme/ })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('link', { name: /^Zeta/ })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('link', { name: 'Create workspace' })).toHaveFocus();
    await user.tab({ shift: true });
    await user.tab({ shift: true });
    await user.keyboard('{Enter}');

    await waitFor(() => expect(router.state.location.pathname).toBe(`/w/${ACME_ID}`));
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: /^Zeta/ })).not.toBeInTheDocument(),
    );
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });

  it('closes with Escape and returns focus to the button', async () => {
    const { user, button } = await openSwitcher();
    await screen.findByRole('link', { name: /Personal/ });
    await user.tab();

    await user.keyboard('{Escape}');

    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveFocus();
    expect(screen.queryByRole('link', { name: /Personal/ })).not.toBeInTheDocument();
  });

  it('closes on a click outside', async () => {
    const { user, button } = await openSwitcher();
    await screen.findByRole('link', { name: /Personal/ });

    await user.click(screen.getByRole('main'));

    expect(button).toHaveAttribute('aria-expanded', 'false');
  });

  it('stays open on a click inside the panel', async () => {
    const { user, button } = await openSwitcher();
    await screen.findByRole('link', { name: /Personal/ });

    await user.click(screen.getByRole('link', { name: /Personal/ }).closest('div') as HTMLElement);

    expect(button).toHaveAttribute('aria-expanded', 'true');
  });

  it('opens the home page of a chosen workspace and closes', async () => {
    const { user, button, router } = await openSwitcher();

    await user.click(await screen.findByRole('link', { name: /^Zeta/ }));

    await waitFor(() => expect(router.state.location.pathname).toBe(`/w/${OTHER}`));
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });

  it('opens the create page from the Create workspace link', async () => {
    const { user, router } = await openSwitcher();
    await screen.findByRole('link', { name: /Personal/ });

    await user.click(screen.getByRole('link', { name: 'Create workspace' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/workspaces/new'));
  });

  it('requests the list only once for repeated openings', async () => {
    const fetchMock = install();
    const { user, button } = await openSwitcher();
    await screen.findByRole('link', { name: /Personal/ });

    await user.click(button);
    await user.click(button);

    expect(await screen.findByRole('link', { name: /Personal/ })).toBeInTheDocument();
    expect(requestsTo(fetchMock, LIST)).toBe(1);
  });
});
