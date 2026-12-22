import { test as base, type Browser, type BrowserContext } from '@playwright/test';
import { clientIpHeaders } from './identity';

/**
 * Every browser context and API request context of a test sends its own random `X-Forwarded-For`
 * IPv4. The headers are computed per test (and so per repeat), never at module level.
 */
export const test = base.extend<{
  /** Opens one more browser context (for example a second device) with its own random client IP. */
  newClientContext: () => Promise<BrowserContext>;
}>({
  // Playwright reads the fixture's dependencies from the first parameter's pattern, so it must stay.
  // eslint-disable-next-line no-empty-pattern
  extraHTTPHeaders: async ({}, use) => {
    await use(clientIpHeaders());
  },
  newClientContext: async ({ browser, baseURL, viewport }, use) => {
    const opened: BrowserContext[] = [];
    await use(async () => {
      const context = await openContext(browser, baseURL, viewport);
      opened.push(context);
      return context;
    });
    await Promise.all(opened.map((context) => context.close()));
  },
});

async function openContext(
  browser: Browser,
  baseURL: string | undefined,
  viewport: { width: number; height: number } | null,
): Promise<BrowserContext> {
  return browser.newContext({
    ...(baseURL ? { baseURL } : {}),
    ...(viewport ? { viewport } : {}),
    extraHTTPHeaders: clientIpHeaders(),
  });
}

export { expect } from '@playwright/test';
