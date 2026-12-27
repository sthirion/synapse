import type { Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import { cspViolations, watchForProblems, type Problems } from './support/console';
import {
  control,
  expectSaved,
  expectSlideOrder,
  field,
  ORDER_PATH,
  PRESENTATION_PATH,
  refuseSlideSaves,
  responseTo,
  seedPresentation,
  SLIDE_PATH,
  slideButton,
  slideEntries,
} from './support/editor';
import { expectVisibleFocus, tabTo } from './support/keyboard';
import { hasHorizontalOverflow } from './support/layout';
import { renameByApi } from './support/presentations';
import { addMember, apiActorOf, ownerWithWorkspace } from './support/workspaces';

const THREE_SLIDES = [{ title: 'Alpha' }, { title: 'Bravo' }, { title: 'Charlie' }];

/** No CSP violation, console error, page error or failed request, and no injected style element. */
async function expectNoProblems(page: Page, problems: Problems): Promise<void> {
  expect(await cspViolations(page)).toEqual([]);
  expect(problems).toEqual({ consoleErrors: [], pageErrors: [], failedRequests: [] });
  await expect(page.locator('style')).toHaveCount(0);
}

function writesOf(page: Page): string[] {
  const writes: string[] = [];
  page.on('request', (sent) => {
    const { pathname } = new URL(sent.url());
    if (sent.method() !== 'GET' && pathname.includes('/presentations/')) {
      writes.push(`${sent.method()} ${pathname}`);
    }
  });
  return writes;
}

/** The text of a live region, which is visually hidden. */
function said(page: Page, text: string) {
  return page.getByRole('status').filter({ hasText: text });
}

/** The entry that follows the pointer or the arrow keys while it is dragged. */
function dragged(page: Page) {
  return page.locator('[data-dnd-dragging]');
}

test.describe('Editor keyboard journey @TEST', () => {
  test('a host adds, types, drags, moves and deletes with the keyboard and all of it is kept', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    const problems = await watchForProblems(page);
    const { api, workspace } = await ownerWithWorkspace(page, request, baseURL);
    const deck = await seedPresentation(api, workspace.id, [
      { title: 'Alpha' },
      { title: 'Bravo' },
    ]);
    await page.goto(deck.path);
    await expectSlideOrder(page, ['Alpha', 'Bravo']);
    const writes = writesOf(page);
    const orderWrites = () => writes.filter((write) => write.endsWith('/slide-order'));

    // When: add a slide after the first one
    await tabTo(page, control(page, 'Add slide'));
    await page.keyboard.press('Enter');
    await tabTo(page, control(page, 'Content'));
    const added = responseTo(page, 'POST', /\/slides$/);
    await page.keyboard.press('Enter');

    // Then
    expect((await added).status()).toBe(201);
    await expect(slideButton(page, 2, 'Untitled slide')).toBeFocused();
    await expect(slideEntries(page)).toHaveCount(3);

    // When: type its title
    await tabTo(page, field(page, 'Title'));
    const typed = responseTo(page, 'PATCH', SLIDE_PATH);
    await page.keyboard.type('Charlie');
    expect((await typed).status()).toBe(200);

    // Then
    await expectSaved(page);
    await expectSlideOrder(page, ['Alpha', 'Charlie', 'Bravo']);

    // When: pick up the first slide
    await tabTo(page, control(page, 'Reorder slide 1'), 'Shift+Tab');
    await page.keyboard.press('Space');

    // Then: the drag is drawn by the application's own stylesheet
    await expect(dragged(page)).toHaveCSS('position', 'fixed');

    // When: two steps down, then drop
    await page.keyboard.press('ArrowDown');
    await expect(said(page, 'Slide 1 is over position 2 of 3.')).toBeAttached();
    await page.keyboard.press('ArrowDown');
    await expect(said(page, 'Slide 1 is over position 3 of 3.')).toBeAttached();
    const dropped = responseTo(page, 'PUT', ORDER_PATH);
    await page.keyboard.press('Space');

    // Then
    expect((await dropped).status()).toBe(200);
    await expect(dragged(page)).toHaveCount(0);
    await expectSlideOrder(page, ['Charlie', 'Bravo', 'Alpha']);
    await expect(said(page, 'Slide 1 moved to position 3 of 3.')).toBeAttached();
    await expectVisibleFocus(control(page, 'Reorder slide 3'));
    await expectSaved(page);

    // When: pick up again, move and cancel
    await page.keyboard.press('Space');
    await expect(dragged(page)).toHaveCSS('position', 'fixed');
    await page.keyboard.press('ArrowUp');
    await expect(said(page, 'Slide 3 is over position 2 of 3.')).toBeAttached();
    await page.keyboard.press('Escape');

    // Then
    await expect(said(page, 'Move cancelled. Slide 3 is back in its place.')).toBeAttached();
    await expect(dragged(page)).toHaveCount(0);
    await expectSlideOrder(page, ['Charlie', 'Bravo', 'Alpha']);

    // When: the Move button
    await tabTo(page, control(page, 'Move slide 3 up'));
    const movedUp = responseTo(page, 'PUT', ORDER_PATH);
    await page.keyboard.press('Enter');

    // Then: only the drop and this move were sent, not the cancelled drag
    expect((await movedUp).status()).toBe(200);
    await expectSlideOrder(page, ['Charlie', 'Alpha', 'Bravo']);
    await expect(said(page, 'Slide 3 moved to position 2 of 3.')).toBeAttached();
    await expectVisibleFocus(control(page, 'Move slide 2 up'));
    expect(orderWrites()).toHaveLength(2);
    await expectSaved(page);

    // When: delete the last slide
    await tabTo(page, control(page, 'Delete slide 3'));
    await page.keyboard.press('Enter');
    const confirm = page.getByRole('dialog', { name: 'Delete slide 3?' });
    await tabTo(page, confirm.getByRole('button', { name: 'Delete', exact: true }));
    const deleted = responseTo(page, 'DELETE', SLIDE_PATH);
    await page.keyboard.press('Enter');

    // Then
    expect((await deleted).ok()).toBe(true);
    await expect(slideButton(page, 2, 'Alpha')).toBeFocused();
    await expectSaved(page);

    // When
    await page.reload();

    // Then
    await expectSlideOrder(page, ['Charlie', 'Alpha']);
    await expectNoProblems(page, problems);
  });
});

test.describe('Editor drag announcements @TEST', () => {
  test('picking up a slide with the keyboard is announced', async ({ page, request, baseURL }) => {
    // Given
    const { api, workspace } = await ownerWithWorkspace(page, request, baseURL);
    const deck = await seedPresentation(api, workspace.id, THREE_SLIDES);
    await page.goto(deck.path);
    const handle = control(page, 'Reorder slide 1');
    // The drag library adds its live region a frame after the list, together with this description;
    // a pick-up before that is not announced.
    await expect(handle).toHaveAttribute('aria-describedby', /^dnd-kit-description/);
    await handle.focus();

    // When
    await page.keyboard.press('Space');

    // Then
    await expect(said(page, 'Picked up slide 1.')).toBeAttached();
  });
});

test.describe('Editor pointer drag @TEST', () => {
  test('a host drags a slide with the pointer and the order is kept', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    const problems = await watchForProblems(page);
    const { api, workspace } = await ownerWithWorkspace(page, request, baseURL);
    const deck = await seedPresentation(api, workspace.id, THREE_SLIDES);
    await page.goto(deck.path);
    await expectSlideOrder(page, ['Alpha', 'Bravo', 'Charlie']);
    const handle = await control(page, 'Reorder slide 1').boundingBox();
    const last = await slideEntries(page).nth(2).boundingBox();
    if (!handle || !last) throw new Error('The list has no layout.');
    const x = handle.x + handle.width / 2;
    const startY = handle.y + handle.height / 2;

    // When
    await page.mouse.move(x, startY);
    await page.mouse.down();
    await page.mouse.move(x, startY + 20, { steps: 5 });

    // Then: the entry leaves the flow, follows the pointer and shows the drag cursor
    await expect(dragged(page)).toHaveCSS('position', 'fixed');
    await expect(dragged(page)).toHaveCSS('cursor', 'grabbing');
    await expect(page.locator('html')).toHaveCSS('user-select', 'none');
    const before = (await dragged(page).boundingBox())?.y ?? 0;

    // When
    await page.mouse.move(x, last.y + last.height - 4, { steps: 20 });

    // Then
    await expect
      .poll(async () => (await dragged(page).boundingBox())?.y ?? 0)
      .toBeGreaterThan(before);
    await expect(said(page, 'over position 3 of 3.')).toBeAttached();

    // When
    const dropped = responseTo(page, 'PUT', ORDER_PATH);
    await page.mouse.up();

    // Then
    expect((await dropped).status()).toBe(200);
    await expect(dragged(page)).toHaveCount(0);
    await expectSlideOrder(page, ['Bravo', 'Charlie', 'Alpha']);
    await expectSaved(page);
    await page.reload();
    await expectSlideOrder(page, ['Bravo', 'Charlie', 'Alpha']);
    await expectNoProblems(page, problems);
  });

  test('with reduced motion a drag moves the entries without animation', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const { api, workspace } = await ownerWithWorkspace(page, request, baseURL);
    const deck = await seedPresentation(api, workspace.id, THREE_SLIDES);
    await page.goto(deck.path);
    await control(page, 'Reorder slide 1').focus();

    // When
    await page.keyboard.press('Space');
    await expect(dragged(page)).toHaveCSS('position', 'fixed');
    await page.keyboard.press('ArrowDown');
    await expect(said(page, 'Slide 1 is over position 2 of 3.')).toBeAttached();

    // Then
    await expect(dragged(page)).toHaveCSS('transition-duration', '0s');
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
    const dropped = responseTo(page, 'PUT', ORDER_PATH);
    await page.keyboard.press('Space');
    expect((await dropped).status()).toBe(200);
    await expectSlideOrder(page, ['Bravo', 'Alpha', 'Charlie']);
  });
});

test.describe('Editor layout at the 768 px limit @TEST', () => {
  test('editing starts at 768 px and narrowing sends the pending edit', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    const problems = await watchForProblems(page);
    await page.setViewportSize({ width: 768, height: 800 });
    const { api, workspace } = await ownerWithWorkspace(page, request, baseURL);
    const deck = await seedPresentation(api, workspace.id, [
      { title: 'Alpha', notes: 'Say hello' },
    ]);
    await page.goto(deck.path);
    const main = page.getByRole('main');

    // Then
    await expect(field(page, 'Body')).toBeVisible();
    await expect(field(page, 'Presentation title')).toHaveValue('Quiz');
    await expect(control(page, 'Reorder slide 1')).toBeVisible();
    expect(await hasHorizontalOverflow(page)).toBe(false);

    // When
    const flushed = responseTo(page, 'PATCH', SLIDE_PATH);
    await field(page, 'Body').fill('Typed just before narrowing');
    await page.setViewportSize({ width: 767, height: 800 });

    // Then
    expect((await flushed).status()).toBe(200);
    await expect(page.getByText('Editing needs a screen at least 768 pixels wide.')).toBeVisible();
    await expect(main.getByRole('textbox')).toHaveCount(0);
    await expect(main.getByRole('checkbox')).toHaveCount(0);
    await expect(
      main.getByRole('button', { name: /^(Reorder|Move|Duplicate|Delete)/ }),
    ).toHaveCount(0);
    await expect(control(page, 'Add slide')).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Speaker notes' })).toContainText('Say hello');
    await expect(page.getByRole('region', { name: 'Preview' })).toContainText(
      'Typed just before narrowing',
    );
    expect(await hasHorizontalOverflow(page)).toBe(false);

    // When
    await page.setViewportSize({ width: 768, height: 800 });

    // Then
    await expect(field(page, 'Body')).toHaveValue('Typed just before narrowing');
    await expectNoProblems(page, problems);
  });
});

test.describe('Editor version conflict @TEST', () => {
  test('a change by another editor opens the dialog and Reload shows their version', async ({
    page,
    request,
    baseURL,
    newClientContext,
  }) => {
    // Given
    const { api, workspace } = await ownerWithWorkspace(page, request, baseURL);
    const deck = await seedPresentation(api, workspace.id, [
      { title: 'Alpha' },
      { title: 'Bravo' },
    ]);
    const other = await addMember({ api, workspace, outbox: request, newClientContext }, 'editor');
    const loaded = responseTo(page, 'GET', PRESENTATION_PATH);
    await page.goto(deck.path);
    expect((await loaded).status()).toBe(200);
    await slideButton(page, 2, 'Bravo').click();
    await renameByApi(apiActorOf(other.page, baseURL), workspace.id, deck, 'Their title');

    // When
    const refused = responseTo(page, 'PATCH', SLIDE_PATH);
    await field(page, 'Body').fill('Draft');
    expect((await refused).status()).toBe(409);

    // Then
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText(`${other.displayName} changed this presentation at `);
    await expect(dialog.getByLabel('Unsaved body of slide 2')).toHaveValue('Draft');
    const reload = dialog.getByRole('button', { name: 'Reload' });
    await expect(reload).toBeFocused();

    // When
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');

    // Then
    await expect(dialog).toBeVisible();

    // When
    const reread = responseTo(page, 'GET', PRESENTATION_PATH);
    await reload.click();
    expect((await reread).status()).toBe(200);

    // Then
    await expect(dialog).toHaveCount(0);
    await expect(field(page, 'Presentation title')).toHaveValue('Their title');
    await expect(field(page, 'Body')).toHaveValue('');
    await expect(slideButton(page, 2, 'Bravo')).toBeFocused();
    await expect(slideButton(page, 2, 'Bravo')).toHaveAttribute('aria-current', 'true');
  });
});

test.describe('Editor refused value @TEST', () => {
  test('a refused title is marked at the field until Reload', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    const { api, workspace } = await ownerWithWorkspace(page, request, baseURL);
    const deck = await seedPresentation(api, workspace.id, [{ title: 'Alpha' }]);
    await page.goto(deck.path);
    await expect(field(page, 'Title')).toHaveValue('Alpha');
    await refuseSlideSaves(page, 'config.title', 'Server wording that is never shown');
    const atField = page.getByText('This value could not be saved.');
    const notice = page.getByText('Your changes could not be saved.');

    // When
    const refused = responseTo(page, 'PATCH', SLIDE_PATH);
    await field(page, 'Title').fill('Refused title');
    expect((await refused).status()).toBe(400);

    // Then
    await expect(atField).toHaveCount(1);
    await expect(field(page, 'Title')).toHaveAccessibleDescription(
      /This value could not be saved\./,
    );
    await expect(field(page, 'Body')).not.toHaveAccessibleDescription(
      /This value could not be saved\./,
    );
    await expect(notice).toBeVisible();
    await expect(page.getByLabel('Unsaved title of slide 1')).toHaveValue('Refused title');
    await expect(page.getByText('Server wording that is never shown')).toHaveCount(0);

    // When
    const reread = responseTo(page, 'GET', PRESENTATION_PATH);
    await control(page, 'Reload').click();
    expect((await reread).status()).toBe(200);

    // Then
    await expect(field(page, 'Title')).toHaveValue('Alpha');
    await expect(atField).toHaveCount(0);
    await expect(notice).toHaveCount(0);
  });
});

test.describe('Editor image upload @TEST', () => {
  test('a host uploads an image, is asked for alt text, and removes the image again', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    const problems = await watchForProblems(page);
    const { api, workspace } = await ownerWithWorkspace(page, request, baseURL);
    const deck = await seedPresentation(api, workspace.id, [{ title: 'Alpha' }]);
    await page.goto(deck.path);
    const add = page.getByLabel('Add image');
    await expect(add).toBeVisible();
    const png = await page.screenshot({ clip: { x: 0, y: 0, width: 64, height: 48 } });
    const writes = writesOf(page);

    // When: a file that is not an image
    await add.setInputFiles({ name: 'a.gif', mimeType: 'image/gif', buffer: png });

    // Then
    await expect(page.getByRole('alert')).toContainText('Choose a JPEG, PNG or WebP image.');
    expect(writes).toEqual([]);

    // When
    const uploaded = responseTo(page, 'POST', /\/images$/);
    const attached = responseTo(page, 'PATCH', SLIDE_PATH);
    await add.setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: png });

    // Then: attached without alt text, so the slide is not ready
    expect((await uploaded).status()).toBe(201);
    expect((await attached).status()).toBe(200);
    await expectSaved(page);
    await expect(page.getByText('Add alt text, or mark the image as decorative.')).toBeVisible();
    await expect(slideButton(page, 1, 'Alpha')).toContainText('Not ready');

    // When
    const described = responseTo(page, 'PATCH', SLIDE_PATH);
    await field(page, 'Alt text').fill('A red square');
    expect((await described).status()).toBe(200);

    // Then
    await expectSaved(page);
    await expect(page.getByText('Add alt text, or mark the image as decorative.')).toHaveCount(0);
    await expect(slideButton(page, 1, 'Alpha')).not.toContainText('Not ready');

    // When
    await page.reload();

    // Then: the stored image is served and drawn
    const picture = page
      .getByRole('region', { name: 'Preview' })
      .getByRole('img', { name: 'A red square' });
    await expect(picture).toBeVisible();
    await expect
      .poll(() => picture.evaluate((element: HTMLImageElement) => element.naturalWidth))
      .toBeGreaterThan(0);
    await expect(field(page, 'Alt text')).toHaveValue('A red square');

    // When
    const removed = responseTo(page, 'PATCH', SLIDE_PATH);
    await control(page, 'Remove image').click();

    // Then
    expect((await removed).status()).toBe(200);
    await expect(add).toBeFocused();
    await expect(picture).toHaveCount(0);
    await expectNoProblems(page, problems);
  });
});

test.describe('Editor for a viewer @TEST', () => {
  test('a viewer reads slides and notes and is offered no way to change anything', async ({
    page,
    request,
    baseURL,
    newClientContext,
  }) => {
    // Given
    const { api, workspace } = await ownerWithWorkspace(page, request, baseURL);
    const deck = await seedPresentation(api, workspace.id, [
      { title: 'Alpha', notes: 'First note' },
      { title: 'Bravo', notes: 'Second note' },
    ]);
    const viewer = await addMember({ api, workspace, outbox: request, newClientContext }, 'viewer');
    const problems = await watchForProblems(viewer.page);
    const writes = writesOf(viewer.page);
    const main = viewer.page.getByRole('main');

    // When
    await viewer.page.goto(deck.path);
    await slideButton(viewer.page, 2, 'Bravo').click();

    // Then
    await expect(viewer.page.getByText('You can view this presentation.')).toBeVisible();
    await expect(viewer.page.getByRole('heading', { level: 1, name: 'Quiz' })).toBeVisible();
    await expect(viewer.page.getByRole('region', { name: 'Speaker notes' })).toContainText(
      'Second note',
    );
    await expect(viewer.page.getByRole('region', { name: 'Preview' })).toContainText('Bravo');
    await expect(main.getByRole('textbox')).toHaveCount(0);
    await expect(main.getByRole('checkbox')).toHaveCount(0);
    // The two slide entries are the only buttons; the preview offers tabs.
    await expect(main.getByRole('button')).toHaveCount(2);
    await expect(main.getByRole('tab')).toHaveCount(2);
    expect(writes).toEqual([]);
    await expectNoProblems(viewer.page, problems);
  });
});
