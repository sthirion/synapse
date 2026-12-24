import type { Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import { createSignedInHost } from './helpers/host';
import { blockingAxeRules } from './support/accessibility';
import {
  control,
  expectSaved,
  expectSlideOrder,
  field,
  ORDER_PATH,
  PRESENTATION_PATH,
  responseTo,
  seedPresentation,
  SLIDE_PATH,
  slideButton,
  slideEntries,
} from './support/editor';
import { DESKTOP, TABLET } from './support/layout';
import {
  card,
  expectImageLoaded,
  LANDSCAPE_IMAGE,
  SQUARE_IMAGE,
  storedImages,
  uniquePresentationTitle,
} from './support/presentations';
import { DARK_BACKGROUND, LIGHT_BACKGROUND } from './support/theme';
import {
  addMember,
  apiActorOf,
  ownerWithWorkspace,
  personalWorkspaceId,
  workspaceIdOf,
  WRITE_METHODS,
} from './support/workspaces';

const NARROW = { width: 767, height: 1024 };
const NARROW_NOTICE = 'Editing needs a screen at least 768 pixels wide.';
const ALT_ISSUE = 'Add alt text, or mark the image as decorative.';

function preview(page: Page) {
  return page.getByRole('region', { name: 'Preview' });
}

/** The thumbnail has an empty `alt` beside its "Alt text" field, so it has no image role. */
function thumbnail(page: Page) {
  return page.getByRole('group', { name: 'Image' }).locator('img');
}

/** Types into a slide field and waits until the server has the text. */
async function fillSlideField(page: Page, name: string, value: string): Promise<void> {
  const saved = responseTo(page, 'PATCH', SLIDE_PATH);
  await field(page, name).fill(value);
  expect((await saved).status()).toBe(200);
  await expectSaved(page);
}

async function uploadThroughAddImage(page: Page, filePath: string): Promise<void> {
  const uploaded = responseTo(page, 'POST', /\/images$/);
  const attached = responseTo(page, 'PATCH', SLIDE_PATH);
  await page.getByLabel('Add image').setInputFiles(filePath);
  expect((await uploaded).status()).toBe(201);
  expect((await attached).status()).toBe(200);
  await expectSaved(page);
}

test.describe('Editor journeys @TEST', () => {
  test.use({ viewport: DESKTOP });

  test('a host builds a presentation with images, reorders it and finds it unchanged', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    await createSignedInHost(page, request);
    const workspaceId = await personalWorkspaceId(apiActorOf(page, baseURL));
    await page.goto(`/w/${workspaceId}`);
    await expect(page.getByText('There are no presentations here yet.')).toBeVisible();
    const title = uniquePresentationTitle();
    const slides = [
      { title: 'Opening', body: 'Welcome everyone' },
      { title: 'Landscape', body: 'A view from the hills' },
      { title: 'Square', body: 'A red frame' },
      { title: 'Closing', body: 'Thank you' },
    ] as const;
    const alt = 'Green hills under a yellow sun';

    // When
    await control(page, 'New presentation').click();

    // Then
    await expect(page).toHaveURL(new RegExp(`/w/${workspaceId}/p/[^/]+$`));
    await expect(slideEntries(page)).toHaveCount(1);

    // When: title, first slide and three more slides
    const renamed = responseTo(page, 'PATCH', PRESENTATION_PATH);
    await field(page, 'Presentation title').fill(title);
    expect((await renamed).status()).toBe(200);
    for (const [index, slide] of slides.entries()) {
      if (index > 0) {
        await control(page, 'Add slide').click();
        const added = responseTo(page, 'POST', /\/slides$/);
        await control(page, 'Content').click();
        expect((await added).status()).toBe(201);
        await expect(slideButton(page, index + 1, 'Untitled slide')).toBeFocused();
      }
      await fillSlideField(page, 'Title', slide.title);
      await fillSlideField(page, 'Body', slide.body);
    }

    // Then
    await expectSlideOrder(
      page,
      slides.map((slide) => slide.title),
    );
    await expectSaved(page);

    // When: an image with alt text on slide 2
    await slideButton(page, 2, 'Landscape').click();
    await uploadThroughAddImage(page, LANDSCAPE_IMAGE);
    await fillSlideField(page, 'Alt text', alt);

    // Then
    await expectImageLoaded(thumbnail(page));
    await expectImageLoaded(preview(page).getByRole('img', { name: alt }));
    await expect(slideButton(page, 2, 'Landscape')).not.toContainText('Not ready');

    // When: an image without alt text on slide 3
    await slideButton(page, 3, 'Square').click();
    await uploadThroughAddImage(page, SQUARE_IMAGE);

    // Then
    await expect(page.getByRole('checkbox', { name: 'Decorative image' })).not.toBeChecked();
    await expect(field(page, 'Alt text')).toHaveValue('');
    await expect(page.getByText(ALT_ISSUE)).toBeVisible();
    await expect(slideButton(page, 3, 'Square')).toContainText('Not ready');

    // When: drag slide 4 to the top with the pointer
    const handle = control(page, 'Reorder slide 4');
    await handle.scrollIntoViewIfNeeded();
    const from = await handle.boundingBox();
    if (!from) throw new Error('The list has no layout.');
    const x = from.x + from.width / 2;
    await page.mouse.move(x, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, from.y - 20, { steps: 5 });
    await expect(page.locator('[data-dnd-dragging]')).toHaveCSS('position', 'fixed');
    // The list is taller than the screen: scroll up with the wheel, as a host would while dragging.
    await page.mouse.wheel(0, -2000);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    const first = await slideEntries(page).first().boundingBox();
    if (!first) throw new Error('The list has no layout.');
    await page.mouse.move(x, first.y + first.height / 2, { steps: 20 });
    await expect(
      page.getByRole('status').filter({ hasText: 'is over position 1 of 4.' }),
    ).toBeAttached();
    const dropped = responseTo(page, 'PUT', ORDER_PATH);
    await page.mouse.up();

    // Then
    const reordered = ['Closing', 'Opening', 'Landscape', 'Square'];
    await expectSlideOrder(page, reordered);
    await expect(
      page.getByRole('status').filter({ hasText: 'Slide 4 moved to position 1 of 4.' }),
    ).toBeAttached();
    expect((await dropped).status()).toBe(200);
    await expectSaved(page);

    // When
    await page.reload();

    // Then: everything is as the host left it
    await expect(field(page, 'Presentation title')).toHaveValue(title);
    await expectSlideOrder(page, reordered);
    for (const [position, name] of reordered.entries()) {
      await slideButton(page, position + 1, name).click();
      await expect(field(page, 'Title')).toHaveValue(name);
      const body = slides.find((slide) => slide.title === name)?.body ?? '';
      await expect(field(page, 'Body')).toHaveValue(body);
    }
    await slideButton(page, 3, 'Landscape').click();
    await expect(field(page, 'Alt text')).toHaveValue(alt);
    await expectImageLoaded(thumbnail(page));
    await expectImageLoaded(preview(page).getByRole('img', { name: alt }));
    await expect(slideButton(page, 3, 'Landscape')).not.toContainText('Not ready');
    await slideButton(page, 4, 'Square').click();
    await expectImageLoaded(thumbnail(page));
    await expectImageLoaded(preview(page).locator('img'));
    await expect(slideButton(page, 4, 'Square')).toContainText('Not ready');
    expect(storedImages(workspaceId)).toHaveLength(2);

    // When
    await page.getByRole('link', { name: 'Back to library' }).click();

    // Then
    await expect(card(page, title)).toContainText('4 slides');

    // When: close the page with an edit that was not sent yet
    await page.getByRole('link', { name: title, exact: true }).click();
    await slideButton(page, 1, 'Closing').click();
    const typed = 'Goodbye';
    const flushed = responseTo(page, 'PATCH', SLIDE_PATH);
    const asked = page.waitForEvent('dialog');
    await field(page, 'Title').fill(typed);
    await page.close({ runBeforeUnload: true });
    const dialog = await asked;

    // Then: the browser asks, and staying keeps the edit
    expect(dialog.type()).toBe('beforeunload');
    await dialog.dismiss();
    expect((await flushed).status()).toBe(200);
    expect(page.isClosed()).toBe(false);
    await expectSaved(page);
    await page.reload();
    await expect(field(page, 'Title')).toHaveValue(typed);
  });

  test('editing needs 768 px and narrowing sends the pending edit at once', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    await page.setViewportSize(TABLET);
    // Lets the test stop the page's timers, so the save debounce cannot fire by itself.
    await page.clock.install();
    const { api, workspace } = await ownerWithWorkspace(page, request, baseURL);
    const deck = await seedPresentation(
      api,
      workspace.id,
      [{ title: 'Alpha' }, { title: 'Bravo' }],
      uniquePresentationTitle(),
    );
    await page.goto(deck.path);
    const main = page.getByRole('main');
    const editControls = main.getByRole('button', { name: /^(Reorder|Move|Duplicate|Delete)/ });
    let narrow = false;
    const writesWhileNarrow: string[] = [];
    page.on('request', (sent) => {
      if (narrow && WRITE_METHODS.has(sent.method())) {
        writesWhileNarrow.push(`${sent.method()} ${new URL(sent.url()).pathname}`);
      }
    });
    async function expectEditControls(): Promise<void> {
      await expect(field(page, 'Presentation title')).toBeVisible();
      await expect(control(page, 'Add slide')).toBeVisible();
      await expect(field(page, 'Title')).toBeVisible();
      await expect(field(page, 'Body')).toBeVisible();
    }

    // Then: 768 px
    await expectEditControls();

    // When: 767 px
    narrow = true;
    await page.setViewportSize(NARROW);

    // Then
    await expect(page.getByText(NARROW_NOTICE)).toBeVisible();
    await expect(control(page, 'Add slide')).toHaveCount(0);
    await expect(editControls).toHaveCount(0);
    await expect(main.getByRole('textbox')).toHaveCount(0);
    await expect(page.getByLabel('Add image')).toHaveCount(0);

    // When: the list and the preview tabs
    await slideButton(page, 2, 'Bravo').click();
    await page.getByRole('tab', { name: 'Phone' }).click();

    // Then
    await expect(slideButton(page, 2, 'Bravo')).toHaveAttribute('aria-current', 'true');
    await expect(page.getByRole('tab', { name: 'Phone' })).toHaveAttribute('aria-selected', 'true');
    await expect(preview(page)).toContainText('Bravo');

    // When: back to 768 px
    narrow = false;
    await page.setViewportSize(TABLET);

    // Then
    await expectEditControls();
    expect(writesWhileNarrow).toEqual([]);

    // When: narrow within the debounce after typing; with the clock paused only the flush can send
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 10_000);
    const typed = 'Typed just before narrowing';
    const flushed = responseTo(page, 'PATCH', SLIDE_PATH);
    await field(page, 'Title').fill(typed);
    narrow = true;
    await page.setViewportSize(NARROW);

    // Then
    expect((await flushed).status()).toBe(200);
    await page.clock.resume();
    await page.reload();
    await expect(page.getByText(NARROW_NOTICE)).toBeVisible();
    await expect(slideEntries(page).nth(1)).toContainText(typed);
    expect(writesWhileNarrow).toEqual([
      `PATCH /api/workspaces/${workspaceIdOf(page)}/presentations/${deck.id}/slides/${deck.slideIds[1]}`,
    ]);
  });

  test('a stale edit opens the conflict dialog and Reload shows the other version', async ({
    page,
    request,
    baseURL,
    newClientContext,
  }) => {
    // Given
    const { api, workspace } = await ownerWithWorkspace(page, request, baseURL);
    const deck = await seedPresentation(
      api,
      workspace.id,
      [{ title: 'Alpha', body: 'Original body' }],
      uniquePresentationTitle(),
    );
    const editor = await addMember({ api, workspace, outbox: request, newClientContext }, 'editor');
    for (const open of [page, editor.page]) {
      await open.goto(deck.path);
      await expect(field(open, 'Body')).toHaveValue('Original body');
    }
    const theirs = 'Changed by the editor';
    const unsaved = 'The owner never saved this';
    await fillSlideField(editor.page, 'Title', theirs);

    // When
    const refused = responseTo(page, 'PATCH', SLIDE_PATH);
    await field(page, 'Body').fill(unsaved);
    expect((await refused).status()).toBe(409);

    // Then
    const dialog = page.getByRole('alertdialog');
    const author = editor.displayName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    await expect(
      dialog.getByText(
        new RegExp(`^${author} changed this presentation at .*\\d{1,2}:\\d{2}.*\\.$`),
      ),
    ).toBeVisible();
    const kept = dialog.getByLabel('Unsaved body of slide 1');
    await expect(kept).toHaveValue(unsaved);
    await expect(kept).toHaveAttribute('readonly', '');
    for (const viewport of [DESKTOP, TABLET]) {
      await page.setViewportSize(viewport);
      for (const [scheme, background] of [
        ['light', LIGHT_BACKGROUND],
        ['dark', DARK_BACKGROUND],
      ] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await expect(page.locator('body')).toHaveCSS('background-color', background);
        await expect(dialog).toBeVisible();
        expect(await blockingAxeRules(page)).toEqual([]);
      }
    }

    // When
    await dialog.getByRole('button', { name: 'Reload' }).click();

    // Then
    await expect(dialog).toHaveCount(0);
    await expect(field(page, 'Title')).toHaveValue(theirs);
    await expect(slideButton(page, 1, theirs)).toHaveAttribute('aria-current', 'true');
    await expect(slideButton(page, 1, theirs)).toBeFocused();

    // When / Then: neither host sees the refused text after a reload
    for (const open of [page, editor.page]) {
      await open.reload();
      await expect(field(open, 'Title')).toHaveValue(theirs);
      await expect(field(open, 'Body')).toHaveValue('Original body');
      await expect(open.getByRole('alertdialog')).toHaveCount(0);
    }
  });
});
