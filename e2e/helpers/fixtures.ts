import { test as base, type Browser, type BrowserContext } from '@playwright/test';
import { OwnServer } from '../support/own-server';
import { clientIpHeaders } from './identity';

interface ClientOptions {
  /** Default: the test's viewport. */
  readonly viewport?: { readonly width: number; readonly height: number };
  /** Default: the shared server. */
  readonly baseURL?: string;
}

/**
 * Every browser context and API request context of a test sends its own random `X-Forwarded-For`
 * IPv4. The headers are computed per test (and so per repeat), never at module level.
 */
export const test = base.extend<{
  /** Opens one more browser context (for example a second device) with its own random client IP. */
  newClientContext: (options?: ClientOptions) => Promise<BrowserContext>;
  /** A server of the test's own, not yet started; stopped and removed also after a failure. */
  ownServer: OwnServer;
}>({
  // Playwright reads the fixture's dependencies from the first parameter's pattern, so it must stay.
  // eslint-disable-next-line no-empty-pattern
  extraHTTPHeaders: async ({}, use) => {
    await use(clientIpHeaders());
  },
  newClientContext: async ({ browser, baseURL, viewport }, use) => {
    const opened: BrowserContext[] = [];
    await use(async (options = {}) => {
      const context = await openContext(
        browser,
        options.baseURL ?? baseURL,
        options.viewport ?? viewport,
      );
      opened.push(context);
      return context;
    });
    await Promise.all(opened.map((context) => context.close()));
  },
  // Playwright reads the fixture's dependencies from the first parameter's pattern, so it must stay.
  // eslint-disable-next-line no-empty-pattern
  ownServer: async ({}, use) => {
    const server = await OwnServer.create();
    try {
      await use(server);
    } finally {
      await server.dispose();
    }
  },
});

async function openContext(
  browser: Browser,
  baseURL: string | undefined,
  viewport: { readonly width: number; readonly height: number } | null,
): Promise<BrowserContext> {
  return browser.newContext({
    ...(baseURL ? { baseURL } : {}),
    ...(viewport ? { viewport: { ...viewport } } : {}),
    extraHTTPHeaders: clientIpHeaders(),
  });
}

export { expect } from '@playwright/test';
