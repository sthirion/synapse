import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { installFetch, requestsBesidesSession, signedInAs, signedOut } from '../test/fetchMock';
import { renderApp } from '../test/renderApp';

function mainLink(name: string) {
  return within(screen.getByRole('main')).getByRole('link', { name });
}

describe('LandingPage', () => {
  it('shows one h1 and links to join and sign-in', async () => {
    renderApp('/');

    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(mainLink('Join a session')).toHaveAttribute('href', '/join');
    expect(mainLink('Sign in')).toHaveAttribute('href', '/signin');
    await screen.findAllByRole('link', { name: 'Sign in' });
  });

  it('offers a signed-in host the way into the workspace instead of sign-in', async () => {
    installFetch({ 'GET /api/me': signedInAs('Ada') });

    renderApp('/');

    expect(
      await within(screen.getByRole('main')).findByRole('link', { name: 'Enter' }),
    ).toHaveAttribute('href', '/w');
    expect(mainLink('Join a session')).toHaveAttribute('href', '/join');
    expect(screen.queryByRole('link', { name: 'Sign in' })).not.toBeInTheDocument();
    expect(screen.getByText(/enter your workspace to host/)).toBeInTheDocument();
  });

  it('sets the document title to Synapse', async () => {
    renderApp('/');

    expect(document.title).toBe('Synapse');
    await screen.findAllByRole('link', { name: 'Sign in' });
  });

  it('makes no request besides the session check', async () => {
    const fetchMock = installFetch({ 'GET /api/me': signedOut });

    renderApp('/');
    await screen.findAllByRole('link', { name: 'Sign in' });

    expect(requestsBesidesSession(fetchMock)).toEqual([]);
  });

  it('shows the deletion confirmation for the exact navigation state', async () => {
    renderApp({ pathname: '/', state: { accountDeleted: true } });

    expect(await screen.findByRole('status')).toHaveTextContent('Your account has been deleted.');
    await screen.findAllByRole('link', { name: 'Sign in' });
  });

  it.each([undefined, {}, { accountDeleted: 'true' }, { accountDeleted: false }, 'accountDeleted'])(
    'shows no deletion confirmation for the state %j',
    async (state) => {
      renderApp({ pathname: '/', state });
      await screen.findAllByRole('link', { name: 'Sign in' });

      expect(screen.queryByText('Your account has been deleted.')).not.toBeInTheDocument();
    },
  );

  it('opens the join page with an empty code field from "Join a session"', async () => {
    const user = userEvent.setup();
    renderApp('/');

    await user.click(mainLink('Join a session'));

    expect(screen.getByRole('heading', { level: 1, name: 'Join a session' })).toBeInTheDocument();
    expect(screen.getByLabelText('Session code')).toHaveValue('');
  });

  it('opens the sign-in page from "Sign in"', async () => {
    const user = userEvent.setup();
    renderApp('/');

    await user.click(mainLink('Sign in'));

    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in' })).toBeInTheDocument();
  });
});
