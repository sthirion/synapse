import type { Locator, Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import { createSignedInHost } from './helpers/host';
import { blockingAxeRules, expectNamedAndLargeControls } from './support/accessibility';
import { expectVisibleFocus, tabTo } from './support/keyboard';
import { DESKTOP, hasHorizontalOverflow, PHONE } from './support/layout';
import {
  actionsButton,
  announced,
  archivePresentationByApi,
  card,
  chooseAction,
  createPresentationByApi,
  pageHeading,
} from './support/presentations';
import { applyThemeState, THEME_STATES } from './support/theme';
import { apiActorOf, createWorkspace, uniqueWorkspaceName } from './support/workspaces';

const LONG_TITLE = 'W'.repeat(120);
const HTML_TITLE = '<b>x</b>';

async function focusIsInsideDialog(page: Page): Promise<boolean> {
  return page.evaluate(() => document.activeElement?.closest('dialog') != null);
}

async function expectInsideViewportWidth(target: Locator, width: number): Promise<void> {
  const box = await target.boundingBox();
  if (!box) throw new Error('The element has no bounding box.');
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  expect(await target.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
}

test.describe('Library keyboard journey @TEST', () => {
  test('a host works through the cards, panels and dialogs with the keyboard only', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    await createSignedInHost(page, request);
    const api = apiActorOf(page, baseURL);
    const workspace = await createWorkspace(api);
    await createPresentationByApi(api, workspace.id, 'Quiz');
    await page.goto(`/w/${workspace.id}`);
    const actions = actionsButton(page, 'Quiz');
    const item = card(page, 'Quiz');
    await expect(item).toBeVisible();

    // When / Then: logical order through the toolbar and the card, each stop visibly focused
    await tabTo(page, page.getByRole('button', { name: 'New presentation' }));
    for (const next of [
      page.getByLabel('Search presentations'),
      page.getByLabel('Sort by'),
      page.getByRole('main').getByRole('link', { name: 'Quiz', exact: true }),
      page.getByRole('button', { name: 'Present Quiz', exact: true }),
      actions,
    ]) {
      await page.keyboard.press('Tab');
      await expectVisibleFocus(next);
    }
    await expect(actions).toHaveAttribute('aria-expanded', 'false');

    // When
    await page.keyboard.press('Enter');

    // Then
    await expect(actions).toHaveAttribute('aria-expanded', 'true');
    const panelId = await actions.getAttribute('aria-controls');
    await expect(page.locator(`[id="${panelId}"]`)).toBeVisible();
    for (const name of ['Rename', 'Duplicate', 'Copy to workspace', 'Archive']) {
      await page.keyboard.press('Tab');
      await expectVisibleFocus(item.getByRole('button', { name, exact: true }));
    }

    // When
    await page.keyboard.press('Escape');

    // Then
    await expect(actions).toHaveAttribute('aria-expanded', 'false');
    await expectVisibleFocus(actions);

    // When
    await page.keyboard.press('Enter');
    await tabTo(page, item.getByRole('button', { name: 'Rename', exact: true }));
    await page.keyboard.press('Enter');
    const rename = page.getByRole('dialog', { name: 'Rename presentation' });
    const title = rename.getByLabel('Title');

    // Then
    await expect(title).toBeFocused();
    expect(await title.evaluate((element: HTMLInputElement) => element.selectionEnd)).toBe(4);
    for (let index = 0; index < 4; index += 1) {
      await page.keyboard.press('Tab');
      expect(await focusIsInsideDialog(page)).toBe(true);
    }

    // When
    await page.keyboard.press('Escape');

    // Then
    await expect(rename).toBeHidden();
    await expectVisibleFocus(actions);

    // When
    await page.keyboard.press('Enter');
    await tabTo(page, item.getByRole('button', { name: 'Copy to workspace' }));
    await page.keyboard.press('Enter');
    const copy = page.getByRole('dialog', { name: 'Copy to another workspace' });
    const target = copy.getByRole('radio', { name: /^Personal/ });
    await expect(target).toBeFocused();
    await page.keyboard.press('Space');
    await expect(target).toBeChecked();
    await tabTo(page, copy.getByRole('button', { name: 'Copy', exact: true }));
    await page.keyboard.press('Enter');

    // Then
    await expect(announced(page, 'Copied to Personal.')).toBeVisible();
    await expectVisibleFocus(actions);

    // When
    await page.keyboard.press('Enter');
    await tabTo(page, item.getByRole('button', { name: 'Archive', exact: true }));
    await page.keyboard.press('Enter');

    // Then
    await expect(item).toHaveCount(0);
    await expect(pageHeading(page, 'Presentations')).toBeFocused();

    // When
    await tabTo(
      page,
      page.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name: 'Archive' }),
      'Shift+Tab',
    );
    await page.keyboard.press('Enter');
    await tabTo(page, actions);
    await page.keyboard.press('Enter');
    const deleteAction = item.getByRole('button', { name: 'Delete permanently' });
    await tabTo(page, deleteAction);
    await page.keyboard.press('Enter');
    const confirm = page.getByRole('dialog', { name: 'Delete "Quiz" permanently?' });
    await expect(confirm).toBeVisible();
    expect(await focusIsInsideDialog(page)).toBe(true);
    await page.keyboard.press('Escape');

    // Then
    await expect(confirm).toBeHidden();
    await expectVisibleFocus(actions);

    // When
    await page.keyboard.press('Enter');
    await tabTo(page, deleteAction);
    await page.keyboard.press('Enter');
    await tabTo(page, confirm.getByRole('button', { name: 'Delete permanently' }));
    await page.keyboard.press('Enter');

    // Then
    await expect(page.getByText('The archive is empty.')).toBeVisible();
    await expect(pageHeading(page, 'Archive')).toBeFocused();
  });
});

for (const theme of THEME_STATES.slice(0, 2)) {
  test.describe(`Library accessibility in ${theme.name} @TEST`, () => {
    test('has no serious or critical axe violation, and named controls of at least 24 px', async ({
      page,
      request,
      baseURL,
    }) => {
      // Given
      await applyThemeState(page, theme);
      await createSignedInHost(page, request);
      const api = apiActorOf(page, baseURL);
      const workspace = await createWorkspace(api);
      await page.goto(`/w/${workspace.id}`);
      await expect(page.getByText('There are no presentations here yet.')).toBeVisible();
      expect(await blockingAxeRules(page)).toEqual([]);
      await createPresentationByApi(api, workspace.id, 'Quiz');
      const old = await createPresentationByApi(api, workspace.id, 'Old quiz');
      await archivePresentationByApi(api, workspace.id, old.id);
      await page.reload();
      await expect(card(page, 'Quiz')).toBeVisible();

      // Then: the library
      expect(await blockingAxeRules(page)).toEqual([]);
      await expectNamedAndLargeControls(page);

      // When
      await actionsButton(page, 'Quiz').click();

      // Then: the open panel
      expect(await blockingAxeRules(page)).toEqual([]);
      await expectNamedAndLargeControls(page);

      // When / Then: each dialog of the library
      for (const [action, name] of [
        ['Rename', 'Rename presentation'],
        ['Copy to workspace', 'Copy to another workspace'],
      ] as const) {
        await page.reload();
        await chooseAction(page, 'Quiz', action);
        const dialog = page.getByRole('dialog', { name });
        await expect(dialog).toBeVisible();
        if (action === 'Copy to workspace') await expect(dialog.getByRole('radio')).toBeVisible();
        expect(await blockingAxeRules(page)).toEqual([]);
        await expectNamedAndLargeControls(page);
      }

      // When / Then: an empty search
      await page.goto(`/w/${workspace.id}?q=zzz`);
      await expect(page.getByRole('button', { name: 'Clear search' })).toBeVisible();
      expect(await blockingAxeRules(page)).toEqual([]);

      // When / Then: the archive and its delete dialog
      await page.goto(`/w/${workspace.id}/archive`);
      await expect(card(page, 'Old quiz')).toBeVisible();
      expect(await blockingAxeRules(page)).toEqual([]);
      await expectNamedAndLargeControls(page);
      await chooseAction(page, 'Old quiz', 'Delete permanently');
      await expect(page.getByRole('dialog')).toBeVisible();
      expect(await blockingAxeRules(page)).toEqual([]);
      await expectNamedAndLargeControls(page);
    });
  });
}

test.describe('Library at 320 px @TEST', () => {
  test.use({ viewport: PHONE });

  test('long titles, the open panel and every dialog fit without horizontal scrolling', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    await createSignedInHost(page, request);
    const api = apiActorOf(page, baseURL);
    const workspace = await createWorkspace(
      api,
      `${uniqueWorkspaceName()}${'N'.repeat(60)}`.slice(0, 80),
    );
    await createPresentationByApi(api, workspace.id, HTML_TITLE);
    await createPresentationByApi(api, workspace.id, LONG_TITLE);
    const old = await createPresentationByApi(api, workspace.id, LONG_TITLE);
    await archivePresentationByApi(api, workspace.id, old.id);
    await page.goto(`/w/${workspace.id}`);
    const item = card(page, LONG_TITLE);
    await expect(item).toBeVisible();

    // Then: one column, plain text, no overflow
    await expect(page.getByRole('link', { name: HTML_TITLE, exact: true })).toHaveText(HTML_TITLE);
    expect(await hasHorizontalOverflow(page)).toBe(false);
    await expectInsideViewportWidth(item, PHONE.width);
    await expectInsideViewportWidth(card(page, HTML_TITLE), PHONE.width);
    const first = await item.boundingBox();
    const second = await card(page, HTML_TITLE).boundingBox();
    expect(second?.x).toBe(first?.x);
    expect(second?.y ?? 0).toBeGreaterThan(first?.y ?? 0);

    // When
    await actionsButton(page, LONG_TITLE).click();

    // Then: the open panel
    expect(await hasHorizontalOverflow(page)).toBe(false);
    await expectInsideViewportWidth(item, PHONE.width);

    // When / Then: each dialog of the library
    for (const [action, name] of [
      ['Rename', 'Rename presentation'],
      ['Copy to workspace', 'Copy to another workspace'],
    ] as const) {
      await page.reload();
      await chooseAction(page, LONG_TITLE, action);
      const dialog = page.getByRole('dialog', { name });
      await expect(dialog).toBeVisible();
      if (action === 'Copy to workspace') await expect(dialog.getByRole('radio')).toBeVisible();
      await expectInsideViewportWidth(dialog, PHONE.width);
      expect(await hasHorizontalOverflow(page)).toBe(false);
    }

    // When
    await page.goto(`/w/${workspace.id}/archive`);
    await chooseAction(page, LONG_TITLE, 'Delete permanently');

    // Then: the archive and its delete dialog
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expectInsideViewportWidth(dialog, PHONE.width);
    const box = await dialog.boundingBox();
    expect(box?.y ?? -1).toBeGreaterThanOrEqual(0);
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(PHONE.height);
    expect(await hasHorizontalOverflow(page)).toBe(false);
  });
});

test.describe('Library on a wide screen @TEST', () => {
  test.use({ viewport: DESKTOP });

  test('cards form a grid of several columns', async ({ page, request, baseURL }) => {
    // Given
    await createSignedInHost(page, request);
    const api = apiActorOf(page, baseURL);
    const workspace = await createWorkspace(api);
    for (const title of ['One', 'Two', 'Three'])
      await createPresentationByApi(api, workspace.id, title);

    // When
    await page.goto(`/w/${workspace.id}`);
    await expect(card(page, 'One')).toBeVisible();

    // Then
    const newest = await card(page, 'Three').boundingBox();
    const next = await card(page, 'Two').boundingBox();
    expect(next?.y).toBe(newest?.y);
    expect(next?.x ?? 0).toBeGreaterThan(newest?.x ?? 0);
    expect(await hasHorizontalOverflow(page)).toBe(false);
  });
});
