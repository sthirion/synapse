import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeToggle } from './ThemeToggle';

const BLOCKED_STORAGE = {
  getItem: () => {
    throw new Error('blocked');
  },
  setItem: () => {
    throw new Error('blocked');
  },
};

function reset() {
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
}

beforeEach(reset);
afterEach(() => {
  vi.unstubAllGlobals();
  reset();
});

describe('ThemeToggle', () => {
  it('shows "Theme: System" as the accessible name before any choice', () => {
    render(<ThemeToggle />);

    expect(screen.getByRole('button', { name: 'Theme: System' })).toBeInTheDocument();
    expect(document.documentElement).not.toHaveAttribute('data-theme');
  });

  it('has no aria-pressed and is a plain button', () => {
    render(<ThemeToggle />);

    const button = screen.getByRole('button', { name: 'Theme: System' });
    expect(button).not.toHaveAttribute('aria-pressed');
    expect(button).toHaveAttribute('type', 'button');
  });

  it('cycles Light, Dark, System on click, applying and saving each', async () => {
    const user = userEvent.setup();
    render(<ThemeToggle />);

    await user.click(screen.getByRole('button'));
    expect(screen.getByRole('button', { name: 'Theme: Light' })).toBeInTheDocument();
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
    expect(localStorage.getItem('synapse.theme')).toBe('light');

    await user.click(screen.getByRole('button'));
    expect(screen.getByRole('button', { name: 'Theme: Dark' })).toBeInTheDocument();
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    expect(localStorage.getItem('synapse.theme')).toBe('dark');

    await user.click(screen.getByRole('button'));
    expect(screen.getByRole('button', { name: 'Theme: System' })).toBeInTheDocument();
    expect(document.documentElement).not.toHaveAttribute('data-theme');
    expect(localStorage.getItem('synapse.theme')).toBe('system');
  });

  it.each(['{Enter}', ' '])('activates from the keyboard with %j and keeps focus', async (key) => {
    const user = userEvent.setup();
    render(<ThemeToggle />);

    await user.tab();
    await user.keyboard(key);

    const button = screen.getByRole('button', { name: 'Theme: Light' });
    expect(button).toHaveFocus();
  });

  it('starts from the saved theme', () => {
    localStorage.setItem('synapse.theme', 'dark');

    render(<ThemeToggle />);

    expect(screen.getByRole('button', { name: 'Theme: Dark' })).toBeInTheDocument();
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
  });

  it('falls back to System for an invalid saved value and the next press saves a valid one', async () => {
    const user = userEvent.setup();
    localStorage.setItem('synapse.theme', 'blue');
    render(<ThemeToggle />);

    expect(screen.getByRole('button', { name: 'Theme: System' })).toBeInTheDocument();
    expect(document.documentElement).not.toHaveAttribute('data-theme');

    await user.click(screen.getByRole('button'));

    expect(localStorage.getItem('synapse.theme')).toBe('light');
  });

  it('still changes the theme for the page when storage is blocked, without errors', async () => {
    const user = userEvent.setup();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.stubGlobal('localStorage', BLOCKED_STORAGE);
    render(<ThemeToggle />);

    await user.click(screen.getByRole('button', { name: 'Theme: System' }));

    expect(screen.getByRole('button', { name: 'Theme: Light' })).toBeInTheDocument();
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
