import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderApp } from './test/renderApp';

let seenClient: QueryClient | undefined;

function Probe() {
  seenClient = useQueryClient();
  return <p>probe rendered</p>;
}

describe('App', () => {
  it('renders routes inside the query client provider it was given', () => {
    const { queryClient } = renderApp('/', [{ path: '/', element: <Probe /> }]);

    expect(screen.getByText('probe rendered')).toBeInTheDocument();
    expect(seenClient).toBe(queryClient);
  });
});
