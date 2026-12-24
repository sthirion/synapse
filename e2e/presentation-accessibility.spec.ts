import type { Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import { createSignedInHost } from './helpers/host';
import { blockingAxeRules, expectContrastingFocus } from './support/accessibility';
import { control, field, seedPresentation, slideButton } from './support/editor';
import { DESKTOP, PHONE, TABLET } from './support/layout';
import {
  archivePresentationByApi,
  card,
  chooseAction,
  createPresentationByApi,
  actionsButton,
  LANDSCAPE_IMAGE,
  uniquePresentationTitle,
  updateSlideByApi,
  uploadImageByApi,
} from './support/presentations';
import {
  DARK_BACKGROUND,
  LIGHT_BACKGROUND,
  saveRawTheme,
  switchThemeState,
  THEME_STATES,
  type ThemeState,
} from './support/theme';
import {
  apiActorOf,
  createWorkspace,
  ownerWithWorkspace,
  personalWorkspaceId,
} from './support/workspaces';

/** Explicit Light and explicit Dark. */
const EXPLICIT_THEMES = THEME_STATES.slice(0, 2);
const LIST_WIDTHS = [PHONE, TABLET, DESKTOP];
const EDITOR_WIDTHS = [TABLET, DESKTOP];
const FOCUS_STOPS = 15;

async function openInTheme(page: Page, theme: ThemeState, path: string): Promise<void> {
  await switchThemeState(page, theme);
  await page.goto(path);
  await expect(page.locator('body')).toHaveCSS(
    'background-color',
    theme.saved === 'dark' ? DARK_BACKGROUND : LIGHT_BACKGROUND,
  );
}

test.describe('Presentation accessibility @TEST', () => {
  test('the library states have no blocking violation and a contrasting focus', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    await createSignedInHost(page, request);
    const api = apiActorOf(page, baseURL);
    const personalId = await personalWorkspaceId(api);
    const workspace = await createWorkspace(api);
    const title = uniquePresentationTitle();
    await createPresentationByApi(api, workspace.id, title);
    await createPresentationByApi(api, workspace.id, uniquePresentationTitle());
    const library = `/w/${workspace.id}`;

    for (const theme of EXPLICIT_THEMES) {
      for (const viewport of LIST_WIDTHS) {
        await page.setViewportSize(viewport);

        // When / Then: cards
        await openInTheme(page, theme, library);
        await expect(card(page, title)).toBeVisible();
        expect(await blockingAxeRules(page)).toEqual([]);

        // When / Then: the actions panel
        await actionsButton(page, title).click();
        expect(await blockingAxeRules(page)).toEqual([]);

        // When / Then: the rename dialog
        await card(page, title).getByRole('button', { name: 'Rename' }).click();
        await expect(page.getByRole('dialog', { name: 'Rename presentation' })).toBeVisible();
        expect(await blockingAxeRules(page)).toEqual([]);
        await page.keyboard.press('Escape');

        // When / Then: the copy dialog
        await chooseAction(page, title, 'Copy to workspace');
        const copy = page.getByRole('dialog', { name: 'Copy to another workspace' });
        await expect(copy.getByRole('radio')).toBeVisible();
        expect(await blockingAxeRules(page)).toEqual([]);

        // When / Then: the empty personal library
        await page.goto(`/w/${personalId}`);
        await expect(page.getByText('There are no presentations here yet.')).toBeVisible();
        expect(await blockingAxeRules(page)).toEqual([]);
      }
    }

    for (const theme of EXPLICIT_THEMES) {
      // When / Then: focus outlines
      await openInTheme(page, theme, library);
      await expect(card(page, title)).toBeVisible();
      await expectContrastingFocus(page, FOCUS_STOPS);
    }
  });

  test('the archive states have no blocking violation', async ({ page, request, baseURL }) => {
    // Given
    const { api, workspace } = await ownerWithWorkspace(page, request, baseURL);
    const title = uniquePresentationTitle();
    for (const name of [title, uniquePresentationTitle()]) {
      const created = await createPresentationByApi(api, workspace.id, name);
      await archivePresentationByApi(api, workspace.id, created.id);
    }

    for (const theme of EXPLICIT_THEMES) {
      for (const viewport of LIST_WIDTHS) {
        await page.setViewportSize(viewport);

        // When / Then: cards
        await openInTheme(page, theme, `/w/${workspace.id}/archive`);
        await expect(card(page, title)).toBeVisible();
        expect(await blockingAxeRules(page)).toEqual([]);

        // When / Then: the delete dialog
        await chooseAction(page, title, 'Delete permanently');
        await expect(page.getByRole('dialog')).toBeVisible();
        expect(await blockingAxeRules(page)).toEqual([]);
      }
    }
  });

  test('the editor states have no blocking violation and a contrasting focus', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    const { api, workspace } = await ownerWithWorkspace(page, request, baseURL);
    const deck = await seedPresentation(
      api,
      workspace.id,
      [{ title: 'Pictured' }, { title: 'Undescribed' }, { title: 'Plain' }],
      uniquePresentationTitle(),
    );
    let version = deck.version;
    for (const [index, imageAlt] of ['Green hills', ''].entries()) {
      const image = await uploadImageByApi(api, workspace.id, LANDSCAPE_IMAGE);
      ({ version } = await updateSlideByApi(
        api,
        workspace.id,
        { id: deck.id, version },
        deck.slideIds[index] ?? '',
        { imageId: image.id, imageAlt },
      ));
    }

    for (const theme of EXPLICIT_THEMES) {
      for (const viewport of EDITOR_WIDTHS) {
        await page.setViewportSize(viewport);
        await openInTheme(page, theme, deck.path);

        // When / Then: an image with alt text
        await expect(field(page, 'Alt text')).toHaveValue('Green hills');
        expect(await blockingAxeRules(page)).toEqual([]);

        // When / Then: a slide that is not ready
        await slideButton(page, 2, 'Undescribed').click();
        await expect(
          page.getByText('Add alt text, or mark the image as decorative.'),
        ).toBeVisible();
        expect(await blockingAxeRules(page)).toEqual([]);

        // When / Then: the add-slide menu
        await control(page, 'Add slide').click();
        await expect(control(page, 'Content')).toBeVisible();
        expect(await blockingAxeRules(page)).toEqual([]);
        await control(page, 'Add slide').click();

        // When / Then: the delete dialog
        await control(page, 'Delete slide 2').click();
        const dialog = page.getByRole('dialog', { name: 'Delete slide 2?' });
        await expect(dialog).toBeVisible();
        expect(await blockingAxeRules(page)).toEqual([]);
        await dialog.getByRole('button', { name: 'Cancel' }).click();

        // When / Then: the phone preview
        const phone = page.getByRole('tab', { name: 'Phone' });
        await phone.click();
        await expect(phone).toHaveAttribute('aria-selected', 'true');
        expect(await blockingAxeRules(page)).toEqual([]);

        // When / Then: the image error
        await slideButton(page, 3, 'Plain').click();
        await page.getByLabel('Add image').setInputFiles({
          name: 'notes.txt',
          mimeType: 'text/plain',
          buffer: Buffer.from('not an image'),
        });
        await expect(page.getByRole('alert')).toContainText('Choose a JPEG, PNG or WebP image.');
        expect(await blockingAxeRules(page)).toEqual([]);
      }

      // When / Then: read-only
      await page.setViewportSize({ width: 767, height: 1024 });
      await openInTheme(page, theme, deck.path);
      await expect(
        page.getByText('Editing needs a screen at least 768 pixels wide.'),
      ).toBeVisible();
      expect(await blockingAxeRules(page)).toEqual([]);
    }

    await page.setViewportSize(DESKTOP);
    for (const theme of EXPLICIT_THEMES) {
      // When / Then: focus outlines
      await openInTheme(page, theme, deck.path);
      await expect(field(page, 'Alt text')).toHaveValue('Green hills');
      await expectContrastingFocus(page, FOCUS_STOPS);
    }
  });

  test('the axe check reports an injected low contrast', async ({ page }) => {
    // Given
    await page.emulateMedia({ colorScheme: 'dark' });
    await saveRawTheme(page, 'dark');
    await page.goto('/');
    await expect(page.locator('body')).toHaveCSS('background-color', DARK_BACKGROUND);
    await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible();

    // When
    await page.evaluate(() => {
      const injected = document.createElement('p');
      injected.id = 'low-contrast';
      injected.textContent = 'This text is too faint to read';
      // Through the style object: the Content Security Policy refuses style attributes.
      injected.style.color = '#333333';
      document.querySelector('main')?.append(injected);
    });

    // Then
    expect(await blockingAxeRules(page)).toContainEqual(
      expect.stringMatching(/^color-contrast: .*#low-contrast/),
    );
  });
});
