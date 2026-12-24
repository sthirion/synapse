import type { Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import { createSignedInHost } from './helpers/host';
import { control } from './support/editor';
import { expectVisibleFocus, walkTo } from './support/keyboard';
import { DESKTOP } from './support/layout';
import {
  actionsButton,
  announced,
  card,
  pageHeading,
  uniquePresentationTitle,
  workspaceLink,
} from './support/presentations';
import { apiActorOf, personalWorkspaceId } from './support/workspaces';

/** Opens the card's actions panel and chooses `action`, with Tab and Enter only. */
async function chooseByKeyboard(page: Page, title: string, action: string): Promise<void> {
  await walkTo(page, actionsButton(page, title));
  await page.keyboard.press('Enter');
  await walkTo(page, card(page, title).getByRole('button', { name: action, exact: true }));
  await page.keyboard.press('Enter');
}

test.describe('Library with the keyboard only @TEST', () => {
  test.use({ viewport: DESKTOP });

  test('a host creates, renames, archives, restores and deletes a presentation', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    await createSignedInHost(page, request);
    const workspaceId = await personalWorkspaceId(apiActorOf(page, baseURL));
    await page.goto(`/w/${workspaceId}`);
    const untitled = 'Untitled presentation';
    const title = uniquePresentationTitle();

    // When
    await walkTo(page, control(page, 'New presentation'));
    await page.keyboard.press('Enter');

    // Then
    await expect(page).toHaveURL(new RegExp(`/w/${workspaceId}/p/[^/]+$`));

    // When
    await walkTo(page, page.getByRole('link', { name: 'Back to library' }));
    await page.keyboard.press('Enter');

    // Then
    await expect(card(page, untitled)).toBeVisible();

    // When: rename
    await chooseByKeyboard(page, untitled, 'Rename');
    const rename = page.getByRole('dialog', { name: 'Rename presentation' });
    await expect(rename.getByLabel('Title')).toBeFocused();
    await page.keyboard.type(title);
    await page.keyboard.press('Enter');

    // Then
    await expect(announced(page, 'Presentation renamed.')).toBeVisible();
    await expect(rename).toBeHidden();
    await expectVisibleFocus(actionsButton(page, title));

    // When: archive
    await page.keyboard.press('Enter');
    await walkTo(page, card(page, title).getByRole('button', { name: 'Archive', exact: true }));
    await page.keyboard.press('Enter');

    // Then
    await expect(card(page, title)).toHaveCount(0);
    await expect(pageHeading(page, 'Presentations')).toBeFocused();

    // When
    await walkTo(page, workspaceLink(page, 'Archive'), { key: 'Shift+Tab' });
    await page.keyboard.press('Enter');

    // Then
    await expect(card(page, title)).toBeVisible();

    // When: restore
    await chooseByKeyboard(page, title, 'Restore');

    // Then
    await expect(card(page, title)).toHaveCount(0);
    await expect(pageHeading(page, 'Archive')).toBeFocused();

    // When: archive it again and open the delete dialog
    await walkTo(page, workspaceLink(page, 'Library'), { key: 'Shift+Tab' });
    await page.keyboard.press('Enter');
    await expect(pageHeading(page, 'Presentations')).toBeVisible();
    await chooseByKeyboard(page, title, 'Archive');
    await expect(pageHeading(page, 'Presentations')).toBeFocused();
    await walkTo(page, workspaceLink(page, 'Archive'), { key: 'Shift+Tab' });
    await page.keyboard.press('Enter');
    await expect(pageHeading(page, 'Archive')).toBeVisible();
    await chooseByKeyboard(page, title, 'Delete permanently');
    const confirm = page.getByRole('dialog', { name: `Delete "${title}" permanently?` });

    // Then
    await expect(confirm.locator(':focus')).toHaveCount(1);

    // When
    await page.keyboard.press('Escape');

    // Then
    await expect(confirm).toBeHidden();
    await expectVisibleFocus(actionsButton(page, title));

    // When: reopen and confirm
    await page.keyboard.press('Enter');
    await walkTo(
      page,
      card(page, title).getByRole('button', { name: 'Delete permanently', exact: true }),
    );
    await page.keyboard.press('Enter');
    await walkTo(page, confirm.getByRole('button', { name: 'Delete permanently' }), {
      key: 'Shift+Tab',
    });
    await page.keyboard.press('Enter');

    // Then
    await expect(page.getByText('The archive is empty.')).toBeVisible();
    await expect(pageHeading(page, 'Archive')).toBeFocused();
  });
});
