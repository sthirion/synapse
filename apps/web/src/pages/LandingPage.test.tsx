import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { installFetch, requestsBesidesSession, signedOut } from '../test/fetchMock';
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
