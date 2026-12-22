import { QueryClient } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { createMemoryRouter, type RouteObject } from 'react-router';
import { App } from '../App';
import { routes } from '../routes';

export function renderApp(
  path: string | { pathname: string; search?: string; state?: unknown },
  appRoutes: RouteObject[] = routes,
) {
  const router = createMemoryRouter(appRoutes, { initialEntries: [path] });
  // No delay between the one retry the session query is allowed.
  const queryClient = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  const result = render(<App router={router} queryClient={queryClient} />);
  return { ...result, router, queryClient };
}
