import { screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderApp } from '../test/renderApp';
import { createRoutes } from '../routes';

function Boom(): never {
  throw new Error('secret internal detail');
}

const failingRoutes = createRoutes([{ path: '/', element: <Boom /> }]);

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ErrorPage', () => {
  it('shows a generic error page with a home link and no retry button', () => {
    renderApp('/', failingRoutes);

    expect(
      screen.getByRole('heading', { level: 1, name: 'Something went wrong' }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Go to the home page' })).toHaveAttribute('href', '/');
    // The header's theme toggle is a button; the page content has none.
    expect(within(screen.getByRole('main')).queryByRole('button')).not.toBeInTheDocument();
    expect(document.title).toBe('Something went wrong - Synapse');
  });

  it('leaks no error message or stack into the page', () => {
    const { container } = renderApp('/', failingRoutes);

    expect(container).not.toHaveTextContent('secret internal detail');
    expect(container).not.toHaveTextContent('Boom');
    expect(container).not.toHaveTextContent(/\bat\b.*\.tsx/);
  });

  it('keeps the header and skip link around the error page', () => {
    renderApp('/', failingRoutes);

    expect(screen.getByRole('banner')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Skip to main content' })).toBeInTheDocument();
  });
});
