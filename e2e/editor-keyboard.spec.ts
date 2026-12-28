import type { Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import { createSignedInHost } from './helpers/host';
import {
  control,
  expectSaved,
  expectSlideOrder,
  field,
  ORDER_PATH,
  PRESENTATION_PATH,
  refuseSlideSaves,
  responseTo,
  SLIDE_PATH,
  slideButton,
  slideEntries,
} from './support/editor';
import { expectVisibleFocus, walkTo } from './support/keyboard';
import { DESKTOP } from './support/layout';
import {
  announced,
  createPresentationByApi,
  uniquePresentationTitle,
} from './support/presentations';
import { apiActorOf, personalWorkspaceId } from './support/workspaces';

function dragged(page: Page) {
  return page.locator('[data-dnd-dragging]');
}

/** Tabs to a slide field, types and waits until the server has the text. */
async function typeInto(page: Page, name: 'Title' | 'Body', text: string): Promise<void> {
  await walkTo(page, field(page, name));
  const saved = responseTo(page, 'PATCH', SLIDE_PATH);
  await page.keyboard.type(text);
  expect((await saved).status()).toBe(200);
  await expectSaved(page);
  await expect(page.getByRole('region', { name: 'Preview' })).toContainText(text);
}

test.describe('Editor with the keyboard only @TEST', () => {
  test.use({ viewport: DESKTOP });

  test('a host reloads after a refused title', async ({ page, request, baseURL }) => {
    // Given
    await createSignedInHost(page, request);
    const api = apiActorOf(page, baseURL);
    const workspaceId = await personalWorkspaceId(api);
    const deck = await createPresentationByApi(api, workspaceId, uniquePresentationTitle());
    await page.goto(`/w/${workspaceId}/p/${deck.id}`);
    await walkTo(page, field(page, 'Title'));
    await refuseSlideSaves(page, 'config.title', 'Refused by the stub');
    const refused = responseTo(page, 'PATCH', SLIDE_PATH);
    await page.keyboard.type('Refused title');
    expect((await refused).status()).toBe(400);
    await expect(page.getByText('This value could not be saved.')).toBeVisible();

    // When
    await walkTo(page, control(page, 'Reload'), { key: 'Shift+Tab' });
    const reread = responseTo(page, 'GET', PRESENTATION_PATH);
    await page.keyboard.press('Enter');
    expect((await reread).status()).toBe(200);

    // Then
    await expect(field(page, 'Title')).toHaveValue('');
    await expect(page.getByText('This value could not be saved.')).toHaveCount(0);
    await expect(control(page, 'Reload')).toHaveCount(0);
  });

  test('a host adds, types, reorders, moves and deletes slides', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    await createSignedInHost(page, request);
    const api = apiActorOf(page, baseURL);
    const workspaceId = await personalWorkspaceId(api);
    const deck = await createPresentationByApi(api, workspaceId, uniquePresentationTitle());
    const orderWrites: string[] = [];
    page.on('request', (sent) => {
      if (sent.method() === 'PUT' && ORDER_PATH.test(new URL(sent.url()).pathname)) {
        orderWrites.push(sent.url());
      }
    });
    await page.goto(`/w/${workspaceId}/p/${deck.id}`);
    await expect(slideEntries(page)).toHaveCount(1);

    // When: type on the first slide, then add two more and type on each
    await typeInto(page, 'Title', 'Alpha');
    await typeInto(page, 'Body', 'First body');
    for (const [number, title, key] of [
      [2, 'Bravo', 'Shift+Tab'],
      [3, 'Charlie', 'Shift+Tab'],
    ] as const) {
      await walkTo(page, control(page, 'Add slide'), { key });
      await page.keyboard.press('Enter');
      await walkTo(page, control(page, 'Content'));
      const added = responseTo(page, 'POST', /\/slides$/);
      await page.keyboard.press('Enter');
      expect((await added).status()).toBe(201);

      // Then: the new slide is selected and has the focus
      const entry = slideButton(page, number, 'Untitled slide');
      await expect(entry).toBeFocused();
      await expect(entry).toHaveAttribute('aria-current', 'true');

      await typeInto(page, 'Title', title);
      await typeInto(page, 'Body', `${title} body`);
    }
    await expectSlideOrder(page, ['Alpha', 'Bravo', 'Charlie']);

    // When: drag the last slide to the top
    await walkTo(page, control(page, 'Reorder slide 3'), { key: 'Shift+Tab' });
    await page.keyboard.press('Space');
    await expect(dragged(page)).toHaveCSS('position', 'fixed');
    await page.keyboard.press('ArrowUp');
    await expect(announced(page, 'Slide 3 is over position 2 of 3.')).toBeAttached();
    await page.keyboard.press('ArrowUp');
    await expect(announced(page, 'Slide 3 is over position 1 of 3.')).toBeAttached();
    const dropped = responseTo(page, 'PUT', ORDER_PATH);
    await page.keyboard.press('Space');

    // Then
    expect((await dropped).status()).toBe(200);
    // A new drag is ignored until the drop animation has ended.
    await expect(dragged(page)).toHaveCount(0);
    await expectSlideOrder(page, ['Charlie', 'Alpha', 'Bravo']);
    await expect(announced(page, 'Slide 3 moved to position 1 of 3.')).toBeAttached();
    await expectVisibleFocus(control(page, 'Reorder slide 1'));
    await expectSaved(page);

    // When: the Move button
    await walkTo(page, control(page, 'Move slide 1 down'));
    const moved = responseTo(page, 'PUT', ORDER_PATH);
    await page.keyboard.press('Enter');

    // Then: the focus stays with the slide
    expect((await moved).status()).toBe(200);
    await expectSlideOrder(page, ['Alpha', 'Charlie', 'Bravo']);
    await expect(announced(page, 'Slide 1 moved to position 2 of 3.')).toBeAttached();
    await expectVisibleFocus(control(page, 'Move slide 2 down'));
    await expectSaved(page);

    // When: pick up, move and cancel
    await walkTo(page, control(page, 'Reorder slide 1'), { key: 'Shift+Tab' });
    await page.keyboard.press('Space');
    await expect(dragged(page)).toHaveCSS('position', 'fixed');
    await page.keyboard.press('ArrowDown');
    await expect(announced(page, 'Slide 1 is over position 2 of 3.')).toBeAttached();
    await page.keyboard.press('Escape');

    // Then
    await expect(announced(page, 'Move cancelled. Slide 1 is back in its place.')).toBeAttached();
    await expect(dragged(page)).toHaveCount(0);
    await expectSlideOrder(page, ['Alpha', 'Charlie', 'Bravo']);

    // When: delete the middle slide
    await walkTo(page, control(page, 'Delete slide 2'));
    await page.keyboard.press('Enter');
    const confirm = page.getByRole('dialog', { name: 'Delete slide 2?' });
    await expect(confirm.locator(':focus')).toHaveCount(1);
    await walkTo(page, confirm.getByRole('button', { name: 'Delete', exact: true }), {
      key: 'Shift+Tab',
    });
    const deleted = responseTo(page, 'DELETE', SLIDE_PATH);
    await page.keyboard.press('Enter');

    // Then: the next slide's entry has the focus
    expect((await deleted).ok()).toBe(true);
    await expect(confirm).toBeHidden();
    await expectVisibleFocus(slideButton(page, 2, 'Bravo'));
    await expectSaved(page);
    // Only the drop and the Move button changed the order, not the cancelled drag.
    expect(orderWrites).toHaveLength(2);

    // When
    await page.reload();

    // Then
    await expectSlideOrder(page, ['Alpha', 'Bravo']);
    await expect(field(page, 'Title')).toHaveValue('Alpha');
    await expect(field(page, 'Body')).toHaveValue('First body');
    await walkTo(page, slideButton(page, 2, 'Bravo'));
    await page.keyboard.press('Enter');
    await expect(field(page, 'Title')).toHaveValue('Bravo');
    await expect(field(page, 'Body')).toHaveValue('Bravo body');
  });
});
