import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderApp } from '../test/renderApp';

describe('NotFoundPage', () => {
  it.each(['/nope', '/join/123456/extra', '/signin/x'])('shows not found for %s', (path) => {
    renderApp(path);

    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to the home page' })).toHaveAttribute('href', '/');
    expect(document.title).toBe('Page not found - Synapse');
  });

  it('opens the landing page from the home link', async () => {
    const user = userEvent.setup();
    renderApp('/nope');

    await user.click(screen.getByRole('link', { name: 'Go to the home page' }));

    expect(screen.getByRole('link', { name: 'Join a session' })).toBeInTheDocument();
  });
});
