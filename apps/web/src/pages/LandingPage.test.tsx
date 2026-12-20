import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderApp } from '../test/renderApp';

describe('LandingPage', () => {
  it('shows one h1 and links to join and sign-in', () => {
    renderApp('/');

    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Join a session' })).toHaveAttribute('href', '/join');
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/signin');
  });

  it('sets the document title to Synapse', () => {
    renderApp('/');

    expect(document.title).toBe('Synapse');
  });

  it('makes no request to the API', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    renderApp('/');

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('opens the join page with an empty code field from "Join a session"', async () => {
    const user = userEvent.setup();
    renderApp('/');

    await user.click(screen.getByRole('link', { name: 'Join a session' }));

    expect(screen.getByRole('heading', { level: 1, name: 'Join a session' })).toBeInTheDocument();
    expect(screen.getByLabelText('Session code')).toHaveValue('');
  });

  it('opens the sign-in page from "Sign in"', async () => {
    const user = userEvent.setup();
    renderApp('/');

    await user.click(screen.getByRole('link', { name: 'Sign in' }));

    expect(screen.getByRole('heading', { level: 1, name: 'Sign in' })).toBeInTheDocument();
  });
});
