import { expect, test, type Locator, type Page } from '@playwright/test';
import { activeElementName, blockingAxeRules, collectTabStops } from './support/accessibility';
import { isExpectedSessionProbe } from './support/console';
import { DESKTOP, hasHorizontalOverflow, MIN_TAP_TARGET, PHONE } from './support/layout';
import { COMMON_STOPS } from './support/pages';
import { THEME_STATES, applyThemeState } from './support/theme';

const ACCOUNT_PATH = '/account';
const SHORT_PHONE = { width: 320, height: 300 };
const LONGEST_DISPLAY_NAME = 'W'.repeat(50);
// No break opportunity in 242 letters: only the page's own wrapping can keep it inside 320 px.
const LONGEST_EMAIL = `${'a'.repeat(242)}@example.com`;

const ACCOUNT_TAB_STOPS = [
  ...COMMON_STOPS,
  'Workspaces',
  'Ada',
  'Display name',
  'Save display name',
  'Current password',
  'Show password',
  'New password',
  'Show password',
  'Change password',
  'New email',
  'Change email',
  'Delete account',
] as const;

/** The network answers the account page needs (the session and the delete dialog's check); nothing is ever submitted. */
async function signInAsAda(
  page: Page,
  user: { displayName?: string; email?: string } = {},
): Promise<void> {
  await page.route('**/api/me', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        user: {
          id: 'e2e-user-ada',
          email: 'ada@example.com',
          displayName: 'Ada',
          emailVerified: true,
          ...user,
        },
        sessionExpiresAt: '2099-01-01T00:00:00.000Z',
      }),
    }),
  );
  // Without this the unmocked check reaches the real server as a visitor, answers 401 and ends the session.
  await page.route('**/api/me/deletion-check', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ blocking: [], deletedWithAccount: [] }),
    }),
  );
  // The header's workspace switcher loads this when it opens; unmocked it would end the session the same way.
  await page.route('**/api/workspaces', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ workspaces: [] }),
    }),
  );
}

async function openAccountPage(page: Page, url = ACCOUNT_PATH): Promise<void> {
  await signInAsAda(page);
  await page.goto(url);
  await expect(page.getByRole('heading', { level: 1, name: 'Account' })).toBeVisible();
  await expect(page.getByRole('banner').getByText('Ada')).toBeVisible();
}

/** Sizes of every visible link, button and text field in `scope`. */
async function controlSizes(
  scope: Locator,
): Promise<{ name: string; width: number; height: number }[]> {
  const controls = scope
    .getByRole('link')
    .or(scope.getByRole('button'))
    .or(scope.getByRole('textbox'))
    // Password fields have no ARIA role, so getByRole('textbox') misses them.
    .or(scope.locator('input[type="password"]'))
    .filter({ hasNotText: 'Skip to main content' })
    .filter({ visible: true });
  const count = await controls.count();
  expect(count).toBeGreaterThan(0);
  const sizes: { name: string; width: number; height: number }[] = [];
  for (let index = 0; index < count; index += 1) {
    const control = controls.nth(index);
    await expect(control).toBeVisible();
    const box = await control.boundingBox();
    if (!box) throw new Error(`Control ${index} has no bounding box`);
    sizes.push({
      name: (await control.textContent())?.trim() || (await control.getAttribute('name')) || '',
      width: box.width,
      height: box.height,
    });
  }
  return sizes;
}

function expectTapTargets(sizes: { name: string; width: number; height: number }[]): void {
  for (const size of sizes) {
    expect(size.width, `${size.name} width`).toBeGreaterThanOrEqual(MIN_TAP_TARGET);
    expect(size.height, `${size.name} height`).toBeGreaterThanOrEqual(MIN_TAP_TARGET);
  }
}

const LINK_RESULTS = [
  { query: 'email=approved', role: 'status', text: /Change approved/ },
  { query: 'email=changed', role: 'status', text: /Your email address has been changed/ },
  { query: 'error=TOKEN_EXPIRED', role: 'alert', text: /This email change link has expired/ },
  { query: 'error=INVALID_TOKEN', role: 'alert', text: /This email change link is not valid/ },
] as const;

async function openDeleteDialog(page: Page): Promise<void> {
  await openAccountPage(page);
  await page.getByRole('button', { name: 'Delete account' }).click();
  await expect(page.getByRole('dialog', { name: 'Delete your account?' })).toBeVisible();
}

test.describe('Account page: visitor redirect @TEST', () => {
  test('a visitor opening /account lands on sign-in with next set and no account request', async ({
    page,
  }) => {
    // Given
    const unexpectedErrors: string[] = [];
    const apiPaths: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error' && !isExpectedSessionProbe(message)) {
        unexpectedErrors.push(message.text());
      }
    });
    page.on('request', (request) => {
      const { pathname } = new URL(request.url());
      if (pathname.startsWith('/api/')) apiPaths.push(pathname);
    });

    // When
    await page.goto(ACCOUNT_PATH);

    // Then
    await expect(page).toHaveURL(/\/signin\?next=%2Faccount$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'Delete account' })).toHaveCount(0);
    expect([...new Set(apiPaths)]).toEqual(['/api/me']);
    expect(unexpectedErrors).toEqual([]);
  });
});

test.describe('Account page: accessibility @TEST', () => {
  test('has no serious or critical axe violation', async ({ page }) => {
    // Given
    await openAccountPage(page);

    // When
    const rules = await blockingAxeRules(page);

    // Then
    expect(rules).toEqual([]);
  });

  for (const state of THEME_STATES) {
    test(`has no serious or critical axe violation in ${state.name}`, async ({ page }) => {
      // Given
      await applyThemeState(page, state);
      await openAccountPage(page);

      // When
      const rules = await blockingAxeRules(page);

      // Then
      expect(rules).toEqual([]);
    });

    test(`delete dialog has no serious or critical axe violation in ${state.name}`, async ({
      page,
    }) => {
      // Given
      await applyThemeState(page, state);
      await openDeleteDialog(page);

      // When
      const rules = await blockingAxeRules(page);

      // Then
      expect(rules).toEqual([]);
    });
  }

  test('has a logical Tab order with visible focus', async ({ page, browserName }) => {
    // WebKit's Tab skips links by default (the skip link and the brand link), so the stop list differs by design.
    test.skip(browserName === 'webkit', 'WebKit does not Tab to links by default');

    // Given
    await openAccountPage(page);

    // When
    const stops = await collectTabStops(page, ACCOUNT_TAB_STOPS.length);

    // Then
    expect(stops.map((stop) => stop.name)).toEqual([...ACCOUNT_TAB_STOPS]);
    expect(stops.filter((stop) => !stop.hasVisibleFocus)).toEqual([]);
  });
});

for (const [label, viewport] of [
  ['320 px', PHONE],
  ['1280 px', DESKTOP],
] as const) {
  test.describe(`Account page: layout at ${label} @TEST`, () => {
    test.use({ viewport });

    test('has no horizontal overflow', async ({ page }) => {
      // Given
      await openAccountPage(page);

      // Then
      expect(await hasHorizontalOverflow(page)).toBe(false);
    });

    test('has no horizontal overflow with the delete dialog open', async ({ page }) => {
      // Given
      await openDeleteDialog(page);

      // Then
      expect(await hasHorizontalOverflow(page)).toBe(false);
      const box = await page.getByRole('dialog').boundingBox();
      if (!box) throw new Error('The dialog has no bounding box');
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
    });
  });
}

test.describe('Account page: layout at 320 px with long values @TEST', () => {
  test.use({ viewport: PHONE });

  test('a 50 character display name and a 254 character email wrap without horizontal overflow', async ({
    page,
  }) => {
    // Given
    await signInAsAda(page, { displayName: LONGEST_DISPLAY_NAME, email: LONGEST_EMAIL });

    // When
    await page.goto(ACCOUNT_PATH);
    await expect(page.getByRole('heading', { level: 1, name: 'Account' })).toBeVisible();

    // Then
    await expect(page.getByRole('banner').getByText(LONGEST_DISPLAY_NAME)).toBeVisible();
    await expect(page.getByText(LONGEST_EMAIL)).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Display name' })).toHaveValue(
      LONGEST_DISPLAY_NAME,
    );
    expect(await hasHorizontalOverflow(page)).toBe(false);
  });
});

test.describe('Account page: email link result at 320 px @TEST', () => {
  test.use({ viewport: PHONE });

  for (const result of LINK_RESULTS) {
    test(`the ${result.query} message has no horizontal overflow and keeps 44 px targets`, async ({
      page,
    }) => {
      // Given
      await openAccountPage(page, `${ACCOUNT_PATH}?${result.query}`);

      // When
      await expect(page.getByRole(result.role).filter({ hasText: result.text })).toBeVisible();
      const sizes = await controlSizes(page.locator('body'));

      // Then
      expect(await hasHorizontalOverflow(page)).toBe(false);
      expectTapTargets(sizes);
    });
  }
});

test.describe('Account page: delete dialog in a short viewport @TEST', () => {
  test.use({ viewport: SHORT_PHONE });

  test('stays inside the viewport and scrolls its content', async ({ page }) => {
    // Given
    await openDeleteDialog(page);
    const dialog = page.getByRole('dialog');
    const cancel = dialog.getByRole('button', { name: 'Cancel' });

    // When
    const box = await dialog.boundingBox();
    const scrolls = await dialog.evaluate((element) => element.scrollHeight > element.clientHeight);
    await cancel.scrollIntoViewIfNeeded();
    const cancelBox = await cancel.boundingBox();

    // Then
    if (!box || !cancelBox) throw new Error('The dialog or its Cancel button has no bounding box');
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(SHORT_PHONE.height);
    expect(scrolls).toBe(true);
    expect(cancelBox.y).toBeGreaterThanOrEqual(box.y);
    expect(cancelBox.y + cancelBox.height).toBeLessThanOrEqual(box.y + box.height);
    expect(await hasHorizontalOverflow(page)).toBe(false);
  });
});

test.describe('Account page: tap targets at 320 px @TEST', () => {
  test.use({ viewport: PHONE });

  for (const dialogOpen of [false, true]) {
    test(`every control is at least 44 x 44 px ${dialogOpen ? 'with' : 'without'} the dialog open`, async ({
      page,
    }) => {
      // Given
      if (dialogOpen) await openDeleteDialog(page);
      else await openAccountPage(page);
      const scope = dialogOpen ? page.getByRole('dialog') : page.locator('body');

      // When
      const sizes = await controlSizes(scope);

      // Then
      expectTapTargets(sizes);
    });
  }
});

test.describe('Account page: delete dialog keyboard @TEST', () => {
  test('opens with focus on the password field and traps Tab and Shift+Tab', async ({ page }) => {
    // Given
    await openDeleteDialog(page);
    const dialog = page.getByRole('dialog', { name: 'Delete your account?' });

    // Then
    await expect(dialog.getByLabel('Password', { exact: true })).toBeFocused();

    // When
    const forward: string[] = [];
    for (let index = 0; index < 4; index += 1) {
      await page.keyboard.press('Tab');
      forward.push(await activeElementName(page));
    }

    // Then
    expect(forward).toEqual(['Show password', 'Delete my account', 'Cancel', 'Password']);

    // When
    await page.keyboard.press('Shift+Tab');

    // Then
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    expect(await page.evaluate(() => document.activeElement?.closest('dialog') !== null)).toBe(
      true,
    );
  });

  test('Escape closes the dialog and returns focus to the Delete account button', async ({
    page,
  }) => {
    // Given
    await openDeleteDialog(page);

    // When
    await page.keyboard.press('Escape');

    // Then
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Delete account' })).toBeFocused();
  });

  test('Cancel closes the dialog and returns focus to the Delete account button', async ({
    page,
  }) => {
    // Given
    await openDeleteDialog(page);

    // When
    await page.getByRole('button', { name: 'Cancel' }).click();

    // Then
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Delete account' })).toBeFocused();
  });

  test('the page behind the open dialog is inert', async ({ page }) => {
    // Given
    await openDeleteDialog(page);

    const behind = page.getByRole('button', { name: 'Save display name' });

    // When
    await behind.focus();

    // Then
    await expect(behind).not.toBeFocused();
    expect(await page.evaluate(() => document.activeElement?.closest('dialog') !== null)).toBe(
      true,
    );
  });
});
