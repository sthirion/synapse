import { describe, expect, it } from 'vitest';
import { createViteConfig } from '../vite.config';

describe('createViteConfig', () => {
  it('proxies /api to port 3300 when PORT is unset', () => {
    const config = createViteConfig({});

    expect(config.server?.proxy).toEqual({ '/api': { target: 'http://localhost:3300' } });
  });

  it('proxies /api to port 3300 when PORT is an empty string', () => {
    const config = createViteConfig({ PORT: '' });

    expect(config.server?.proxy).toEqual({ '/api': { target: 'http://localhost:3300' } });
  });

  it('proxies /api to the PORT from the environment', () => {
    const config = createViteConfig({ PORT: '4100' });

    expect(config.server?.proxy).toEqual({ '/api': { target: 'http://localhost:4100' } });
  });

  it('does not inline the module preload polyfill or assets (CSP)', () => {
    const config = createViteConfig({});

    expect(config.build?.modulePreload).toEqual({ polyfill: false });
    expect(config.build?.assetsInlineLimit).toBe(0);
  });
});
