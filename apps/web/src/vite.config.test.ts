import { describe, expect, it } from 'vitest';
import { createViteConfig } from '../vite.config';

describe('createViteConfig', () => {
  it.each([
    ['unset', {}, '3300'],
    ['an empty string', { PORT: '' }, '3300'],
    ['set', { PORT: '4100' }, '4100'],
  ])('proxies /api and the WebSocket of /socket.io when PORT is %s', (_name, env, port) => {
    const config = createViteConfig(env);

    expect(config.server?.proxy).toEqual({
      '/api': { target: `http://localhost:${port}` },
      '/socket.io': { target: `http://localhost:${port}`, ws: true },
    });
  });

  it('does not inline the module preload polyfill or assets (CSP)', () => {
    const config = createViteConfig({});

    expect(config.build?.modulePreload).toEqual({ polyfill: false });
    expect(config.build?.assetsInlineLimit).toBe(0);
  });
});
