import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { beforeEach, describe, expect, it, type Mock } from 'vitest';
import { QUERY_KEYS } from '../constants/queryKeys';
import {
  apiErrorResponse,
  bodiesSentTo,
  installFetch,
  jsonResponse,
  requestsTo,
  signedInAs,
  signedOut,
  type Handler,
} from '../test/fetchMock';
import { renderApp } from '../test/renderApp';
import { OTHER_ID, workspace, workspaceResponse } from '../test/workspaceFixtures';

const CREATE = 'POST /api/workspaces';

let fetchMock: Mock<typeof fetch>;

function install(
  createHandler: Handler = () =>
    jsonResponse(201, { workspace: workspace({ id: OTHER_ID, name: 'Acme 2' }) }),
) {
  fetchMock = installFetch({
    'GET /api/me': signedInAs('Ada'),
    [CREATE]: createHandler,
    [`GET /api/workspaces/${OTHER_ID}`]: workspaceResponse(
      workspace({ id: OTHER_ID, name: 'Acme 2' }),
    ),
  });
}

async function openPage() {
  const user = userEvent.setup();
  const rendered = renderApp('/workspaces/new');
  const field = await screen.findByLabelText('Workspace name');
  return { user, field, ...rendered };
}

async function submit(user: ReturnType<typeof userEvent.setup>, value: string) {
  const field = screen.getByLabelText('Workspace name');
  await user.click(field);
  if (value) await user.paste(value);
  await user.click(screen.getByRole('button', { name: 'Create workspace' }));
}

beforeEach(() => {
  install();
});

describe('CreateWorkspacePage layout', () => {
  it('shows one h1, the title, a labelled field with the hint and a submit button', async () => {
    const { field } = await openPage();

    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(
      screen.getByRole('heading', { level: 1, name: 'Create a workspace' }),
    ).toBeInTheDocument();
    expect(document.title).toBe('Create workspace - Synapse');
    expect(field).toHaveAccessibleDescription('Up to 80 characters');
    expect(screen.getByRole('button', { name: 'Create workspace' })).toBeInTheDocument();
  });

  it('sends a signed-out visitor to sign-in with the page as next', async () => {
    installFetch({ 'GET /api/me': signedOut });
    const { router } = renderApp('/workspaces/new');

    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));
    expect(router.state.location.search).toBe('?next=%2Fworkspaces%2Fnew');
  });

  it('has no accessibility violation, also with an error shown', async () => {
    const { user } = await openPage();
    await submit(user, '');
    await screen.findByRole('alert');

    const result = await axe.run(document.body, {
      rules: { 'color-contrast': { enabled: false } },
    });

    expect(result.violations).toEqual([]);
  });
});

describe('CreateWorkspacePage validation', () => {
  it.each([
    ['empty', '', 'Enter a workspace name.'],
    ['whitespace only', '   ', 'Enter a workspace name.'],
    ['81 code points', 'a'.repeat(81), 'Workspace name must be at most 80 characters.'],
    [
      '80 letters and an emoji (81 code points)',
      `${'a'.repeat(80)}😀`,
      'Workspace name must be at most 80 characters.',
    ],
    ['a control character', 'Ac\tme', 'Workspace name cannot contain control characters.'],
  ])('sends nothing and explains the problem for %s', async (_label, value, message) => {
    const { user, field } = await openPage();

    await submit(user, value);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(message);
    expect(field).toHaveAttribute('aria-describedby', expect.stringContaining(alert.id));
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveFocus();
    expect(requestsTo(fetchMock, CREATE)).toBe(0);
  });

  it.each([
    ['80 letters', 'a'.repeat(80)],
    ['79 letters and an emoji', `${'a'.repeat(79)}😀`],
    ['80 emoji (160 UTF-16 units)', '😀'.repeat(80)],
    ['80 letters with surrounding spaces', `  ${'a'.repeat(80)}  `],
  ])('accepts %s', async (_label, value) => {
    const { user } = await openPage();

    await submit(user, value);

    await waitFor(() => expect(requestsTo(fetchMock, CREATE)).toBe(1));
    expect(bodiesSentTo(fetchMock, CREATE)).toEqual([{ name: value.trim() }]);
  });
});

describe('CreateWorkspacePage submit', () => {
  it('sends the trimmed name once, invalidates the list and opens the new workspace', async () => {
    const { user, router, queryClient } = await openPage();
    queryClient.setQueryData(QUERY_KEYS.workspaces, { workspaces: [] });

    await submit(user, '  Acme 2  ');

    await waitFor(() => expect(router.state.location.pathname).toBe(`/w/${OTHER_ID}`));
    expect(bodiesSentTo(fetchMock, CREATE)).toEqual([{ name: 'Acme 2' }]);
    expect(queryClient.getQueryState(QUERY_KEYS.workspaces)?.isInvalidated).toBe(true);
  });

  it('sends one request for a double submit', async () => {
    let release: (response: Response) => void = () => undefined;
    install(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    const { user } = await openPage();
    await user.click(screen.getByLabelText('Workspace name'));
    await user.paste('Acme 2');

    await user.click(screen.getByRole('button', { name: 'Create workspace' }));
    const busy = await screen.findByRole('button', { name: 'Creating...' });
    await user.click(busy);
    await user.keyboard('{Enter}');

    expect(requestsTo(fetchMock, CREATE)).toBe(1);
    expect(busy).toHaveAttribute('aria-busy', 'true');
    release(jsonResponse(201, { workspace: workspace({ id: OTHER_ID, name: 'Acme 2' }) }));
  });

  it('shows the rate limit message and keeps the typed name', async () => {
    install(() => apiErrorResponse(429, 'rate_limited'));
    const { user, field } = await openPage();

    await submit(user, 'Acme 2');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You have created many workspaces recently. Try again later.',
    );
    expect(field).toHaveValue('Acme 2');
  });

  it('shows the field message for a validation failure on name, not the server text', async () => {
    install(() =>
      apiErrorResponse(400, 'validation_failed', [{ path: 'name', message: 'Server text' }]),
    );
    const { user, field } = await openPage();

    await submit(user, 'Acme 2');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Check the workspace name.');
    expect(alert).not.toHaveTextContent('Server text');
    expect(field).toHaveAttribute('aria-describedby', expect.stringContaining(alert.id));
    expect(field).toHaveValue('Acme 2');
  });

  it.each([
    ['a server failure', () => apiErrorResponse(500, 'internal_error')],
    [
      'a network failure',
      () => {
        throw new TypeError('network');
      },
    ],
  ])('shows the generic message for %s and keeps the name', async (_label, handler) => {
    install(handler);
    const { user, field, router } = await openPage();

    await submit(user, 'Acme 2');

    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong. Try again.');
    expect(field).toHaveValue('Acme 2');
    expect(router.state.location.pathname).toBe('/workspaces/new');
    expect(screen.getByRole('button', { name: 'Create workspace' })).not.toHaveAttribute(
      'aria-busy',
    );
  });
});
