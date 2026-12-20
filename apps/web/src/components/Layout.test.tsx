import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderApp } from '../test/renderApp';

describe('Layout', () => {
  it('renders one banner with the app name linking home and one main landmark', () => {
    renderApp('/signin');

    const banner = screen.getByRole('banner');
    expect(banner).toBeInTheDocument();
    expect(screen.getAllByRole('banner')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Synapse' })).toHaveAttribute('href', '/');
    expect(screen.getAllByRole('main')).toHaveLength(1);
  });

  it('makes main focusable by script only, with the id the skip link targets', () => {
    renderApp('/');

    const main = screen.getByRole('main');
    expect(main).toHaveAttribute('id', 'main');
    expect(main).toHaveAttribute('tabindex', '-1');
  });

  it('puts the skip link first in the tab order', async () => {
    const user = userEvent.setup();
    renderApp('/');

    await user.tab();

    expect(screen.getByRole('link', { name: 'Skip to main content' })).toHaveFocus();
  });

  it('tabs from the skip link to the brand link to the theme toggle', async () => {
    const user = userEvent.setup();
    renderApp('/');

    await user.tab();
    await user.tab();
    expect(screen.getByRole('link', { name: 'Synapse' })).toHaveFocus();
    await user.tab();

    expect(screen.getByRole('button', { name: 'Theme: System' })).toHaveFocus();
  });

  it('moves focus to main when the skip link is activated', async () => {
    const user = userEvent.setup();
    renderApp('/');

    await user.tab();
    await user.keyboard('{Enter}');

    expect(screen.getByRole('main')).toHaveFocus();
  });

  it('does not change the URL when the skip link is activated', async () => {
    const user = userEvent.setup();
    const { router } = renderApp('/join');

    await user.click(screen.getByRole('link', { name: 'Skip to main content' }));

    expect(router.state.location.hash).toBe('');
  });

  it('keeps the header and skip link on the not-found page', () => {
    renderApp('/nope');

    expect(screen.getByRole('banner')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Skip to main content' })).toBeInTheDocument();
  });
});
