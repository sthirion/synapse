import { expect, test } from '@playwright/test';
import { JOIN_CODE_ERROR, LANDING, openShellPage, RESET_PASSWORD } from './support/pages';

test.describe('Web app shell journeys @TEST', () => {
  test('visitor reaches the join page and the sign-in page from the landing page', async ({
    page,
  }) => {
    // Given
    await page.goto('/');

    // When
    await page.getByRole('link', { name: 'Join a session' }).click();

    // Then
    await expect(page).toHaveURL(/\/join$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Join a session' })).toBeVisible();

    // When
    await page.getByRole('link', { name: 'Synapse' }).click();
    await page.getByRole('banner').getByRole('link', { name: 'Sign in' }).click();

    // Then
    await expect(page).toHaveURL(/\/signin$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
  });

  test('join link prefills the session code', async ({ page }) => {
    // Given
    const code = page.getByLabel('Session code');

    // When
    await page.goto('/join/123456');

    // Then
    await expect(code).toHaveValue('123456');
    await expect(page.getByRole('alert')).toHaveCount(0);
  });

  for (const input of ['482 913', ' 482913 ', '482913']) {
    test(`visitor who enters "${input}" reaches the session of that code`, async ({ page }) => {
      // Given
      const requests: string[] = [];
      await page.route('**/api/live/**', (route) => {
        requests.push(new URL(route.request().url()).pathname);
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            sessionId: '00000000-0000-4000-8000-000000000000',
            title: 'Team kick-off',
            joinable: true,
          }),
        });
      });
      await page.goto('/join');

      // When
      await page.getByLabel('Session code').fill(input);
      await page.getByRole('button', { name: 'Join' }).click();

      // Then
      await expect(page).toHaveURL(/\/j\/482913$/);
      await expect(page.getByRole('heading', { level: 1, name: 'Team kick-off' })).toBeVisible();
      expect(requests).toEqual(['/api/live/codes/482913']);
    });
  }

  for (const input of ['48291', '4829134', '482-913', 'abcdef', '']) {
    test(`visitor who enters "${input}" stays on the join page with an error`, async ({ page }) => {
      // Given
      await page.goto('/join');
      const code = page.getByLabel('Session code');

      // When
      await code.fill(input);
      await page.getByRole('button', { name: 'Join' }).click();

      // Then
      await expect(page.getByRole('alert')).toHaveText(JOIN_CODE_ERROR);
      await expect(code).toHaveAttribute('aria-invalid', 'true');
      await expect(code).toBeFocused();
      await expect(page).toHaveURL(/\/join$/);
    });
  }

  test('landing links are in view without scrolling at 320 x 568 px', async ({ page }) => {
    // Given
    await page.setViewportSize({ width: 320, height: 568 });

    // When
    await page.goto('/');

    // Then
    await expect(page.getByRole('link', { name: 'Join a session' })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('main').getByRole('link', { name: 'Sign in' })).toBeInViewport({
      ratio: 1,
    });
    await expect(page.getByRole('banner').getByRole('link', { name: 'Sign in' })).toBeInViewport({
      ratio: 1,
    });
  });

  test('visitor opens the join page from the landing page with the keyboard', async ({ page }) => {
    // Given
    await page.goto('/');
    await expect(page.getByRole('banner').getByRole('link', { name: 'Sign in' })).toBeVisible();
    const join = page.getByRole('link', { name: 'Join a session' });
    for (let press = 0; press <= LANDING.tabStops.indexOf('Join a session'); press += 1) {
      await page.keyboard.press('Tab');
    }
    await expect(join).toBeFocused();

    // When
    await page.keyboard.press('Enter');

    // Then
    await expect(page.getByRole('heading', { level: 1, name: 'Join a session' })).toBeVisible();
  });

  test('visitor activates Join with Space and hears the error for an invalid code', async ({
    page,
  }) => {
    // Given
    await page.goto('/join');
    await page.getByLabel('Session code').fill('12');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Join' })).toBeFocused();

    // When
    await page.keyboard.press('Space');

    // Then
    await expect(page.getByRole('alert')).toHaveText(JOIN_CODE_ERROR);
  });

  test('unknown route shows the not-found page with a way home', async ({ page }) => {
    // Given
    await page.goto('/nope');

    // Then
    await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();

    // When
    await page.getByRole('link', { name: 'Go to the home page' }).click();

    // Then
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('link', { name: 'Join a session' })).toBeVisible();
  });

  test('reset link token is removed from the address bar once the form has loaded', async ({
    page,
  }) => {
    // Given
    const shellPage = RESET_PASSWORD;

    // When
    await openShellPage(page, shellPage);

    // Then
    await expect(page.getByLabel('New password', { exact: true })).toBeVisible();
    await expect(page).toHaveURL(
      (url) => url.pathname + url.search + url.hash === '/reset-password',
    );
  });

  test('skip link is hidden until focused and moves focus to the main landmark', async ({
    page,
  }) => {
    // Given
    await page.goto('/');
    const skipLink = page.getByRole('link', { name: 'Skip to main content' });
    await expect(skipLink).not.toBeInViewport();

    // When
    await page.keyboard.press('Tab');

    // Then
    await expect(skipLink).toBeFocused();
    await expect(skipLink).toBeInViewport();

    // When
    await page.keyboard.press('Enter');

    // Then
    await expect(page.getByRole('main')).toBeFocused();
  });
});
