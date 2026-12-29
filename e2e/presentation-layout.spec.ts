import { randomBytes } from 'node:crypto';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import { createSignedInHost } from './helpers/host';
import { control, seedPresentation, slideButton, slideEntries } from './support/editor';
import { walkTo } from './support/keyboard';
import { DESKTOP, hasHorizontalOverflow, PHONE, TABLET } from './support/layout';
import {
  actionsButton,
  announced,
  archivePresentationByApi,
  card,
  chooseAction,
  createPresentationByApi,
  LANDSCAPE_IMAGE,
  pageHeading,
  uniquePresentationTitle,
  updateSlideByApi,
  uploadImageByApi,
} from './support/presentations';
import { apiActorOf, createWorkspace, ownerWithWorkspace } from './support/workspaces';

const MIN_TARGET = 24;
const PAGE_SIZE = 50;
/** 400% zoom of 1280 x 1024. */
const ZOOMED = { width: 320, height: 256 };
const VIEWPORTS = [PHONE, ZOOMED, { width: 768, height: 1024 }, { width: 1280, height: 800 }];
const SLIDE_COUNT = 12;

/** `length` code points without a space, ending in a random marker. */
function unbroken(length: number): string {
  const marker = randomBytes(4).toString('hex');
  return `${'W'.repeat(length - marker.length)}${marker}`;
}

/** Every match (at least one) is at least 24 by 24 CSS px. */
async function expectTargets(targets: Locator): Promise<void> {
  await expect(targets.first()).toBeVisible();
  const small = await targets.evaluateAll(
    (elements, min) =>
      elements
        .map((element) => ({ element, box: element.getBoundingClientRect() }))
        .filter(({ box }) => box.width < min || box.height < min)
        .map(({ element }) => element.outerHTML.slice(0, 80)),
    MIN_TARGET,
  );
  expect(small).toEqual([]);
}

async function expectInsideViewport(target: Locator, page: Page): Promise<void> {
  const viewport = page.viewportSize();
  const box = await target.boundingBox();
  if (!viewport || !box) throw new Error('The element has no layout.');
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
}

/** The dialog lies inside the viewport; one that is taller than its box scrolls inside. */
async function expectDialogFits(page: Page, dialog: Locator, phone: boolean): Promise<void> {
  await expect(dialog).toBeVisible();
  expect(await hasHorizontalOverflow(page)).toBe(false);
  await expectInsideViewport(dialog, page);
  expect(
    await dialog.evaluate(
      (element) =>
        element.scrollHeight <= element.clientHeight ||
        ['auto', 'scroll'].includes(getComputedStyle(element).overflowY),
    ),
  ).toBe(true);
  if (phone) await expectTargets(dialog.getByRole('button'));
}

async function expectPageTargets(page: Page): Promise<void> {
  const navigation = page.getByRole('navigation', { name: 'Workspace' });
  await expectTargets(navigation.getByRole('link', { name: 'Library' }));
  await expectTargets(navigation.getByRole('link', { name: 'Archive' }));
  await expectTargets(page.getByLabel('Search presentations'));
  await expectTargets(page.getByLabel('Sort by'));
  await expectTargets(page.getByRole('button', { name: /^Actions for / }));
}

/** The focused control is partly in the viewport, and that part is not wholly under the sticky bar. */
async function expectFocusNotObscured(page: Page): Promise<void> {
  const state = await page.evaluate(() => {
    const element = document.activeElement as HTMLElement;
    const bar = document.querySelector('.editor__bar');
    const box = element.getBoundingClientRect();
    const barBox = bar?.getBoundingClientRect();
    const top = Math.max(box.top, 0);
    const bottom = Math.min(box.bottom, innerHeight);
    return {
      control: element.outerHTML.slice(0, 80),
      hasBar: bar !== null,
      inViewport: box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth,
      // The skip link lies over the bar: what counts is which of the two is painted on top.
      covered:
        !!barBox &&
        !bar?.contains(element) &&
        top >= barBox.top &&
        bottom <= barBox.bottom &&
        !element.contains(
          document.elementFromPoint((box.left + box.right) / 2, (top + bottom) / 2),
        ),
      outline: getComputedStyle(element).outlineStyle,
    };
  });
  expect(state.hasBar).toBe(true);
  expect(state.inViewport, state.control).toBe(true);
  expect(state.covered, state.control).toBe(false);
  expect(state.outline, state.control).not.toBe('none');
}

/**
 * Records every animation on the slide list from now on, colour transitions aside: transition and
 * animation start events, plus a sample of each frame for `Element.animate`, which fires neither.
 * The returned function stops after two more frames and names what it saw.
 */
async function watchListAnimations(page: Page): Promise<() => Promise<string[]>> {
  const watcher = await page.getByRole('region', { name: 'Slides' }).evaluateHandle((list) => {
    const seen = new Set<string>();
    const onTransition = (event: Event) => {
      const { propertyName } = event as TransitionEvent;
      if (!propertyName.includes('color')) seen.add(`transition of ${propertyName}`);
    };
    const onAnimation = (event: Event) => {
      seen.add(`animation ${(event as AnimationEvent).animationName}`);
    };
    list.addEventListener('transitionrun', onTransition, true);
    list.addEventListener('animationstart', onAnimation, true);
    let frame = 0;
    const sample = () => {
      for (const animation of document.getAnimations()) {
        const target = (animation.effect as KeyframeEffect | null)?.target;
        const colour =
          animation instanceof CSSTransition && animation.transitionProperty.includes('color');
        if (animation.playState === 'running' && !colour && target && list.contains(target)) {
          seen.add(`running ${animation.constructor.name}`);
        }
      }
      frame = requestAnimationFrame(sample);
    };
    sample();
    return {
      stop: () =>
        new Promise<string[]>((resolve) => {
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              cancelAnimationFrame(frame);
              list.removeEventListener('transitionrun', onTransition, true);
              list.removeEventListener('animationstart', onAnimation, true);
              resolve([...seen]);
            }),
          );
        }),
    };
  });
  return () => watcher.evaluate((active) => active.stop());
}

test.describe('Presentation layout @TEST', () => {
  test('the library and archive reflow and keep large targets at every width', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    await createSignedInHost(page, request);
    const api = apiActorOf(page, baseURL);
    const workspace = await createWorkspace(api, unbroken(80));
    for (let index = 0; index < PAGE_SIZE; index += 1) {
      await createPresentationByApi(api, workspace.id, uniquePresentationTitle());
    }
    // Created last, so it is on the first page of the library.
    const title = unbroken(120);
    await createPresentationByApi(api, workspace.id, title);
    const archivedTitle = unbroken(120);
    const archived = await createPresentationByApi(api, workspace.id, archivedTitle);
    await archivePresentationByApi(api, workspace.id, archived.id);

    for (const viewport of VIEWPORTS) {
      const phone = viewport.width === PHONE.width;
      await page.setViewportSize(viewport);

      // When: the library
      await page.goto(`/w/${workspace.id}`);
      const item = card(page, title);
      await expect(item).toBeVisible();
      const loadMore = page.getByRole('button', { name: 'Load more' });
      await expect(loadMore).toBeVisible();

      // Then
      expect(await hasHorizontalOverflow(page)).toBe(false);
      await expect(item.getByRole('link')).toHaveText(title);
      const box = await item.boundingBox();
      expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(viewport.width);
      if (phone) {
        await expectPageTargets(page);
        await expectTargets(control(page, 'New presentation'));
        await expectTargets(loadMore);
      }

      // When: the actions panel
      const actions = actionsButton(page, title);
      await actions.click();
      const panel = page.locator(`[id="${await actions.getAttribute('aria-controls')}"]`);
      // Centred: scrolling it only just into view can leave a fraction of a pixel outside.
      await panel.evaluate((element) => element.scrollIntoView({ block: 'center' }));

      // Then
      expect(await hasHorizontalOverflow(page)).toBe(false);
      await expectInsideViewport(panel, page);
      if (phone) await expectTargets(panel.getByRole('button'));

      // When / Then: the rename dialog
      await panel.getByRole('button', { name: 'Rename' }).click();
      const rename = page.getByRole('dialog', { name: 'Rename presentation' });
      await expectDialogFits(page, rename, phone);
      await page.keyboard.press('Escape');

      // When / Then: the copy dialog
      await chooseAction(page, title, 'Copy to workspace');
      const copy = page.getByRole('dialog', { name: 'Copy to another workspace' });
      await expect(copy.getByRole('radio')).toBeVisible();
      await expectDialogFits(page, copy, phone);
      await page.keyboard.press('Escape');

      // When: the archive
      await page.goto(`/w/${workspace.id}/archive`);
      await expect(pageHeading(page, 'Archive')).toBeVisible();
      const old = card(page, archivedTitle);
      await expect(old).toBeVisible();

      // Then
      expect(await hasHorizontalOverflow(page)).toBe(false);
      await expect(old.getByRole('link')).toHaveText(archivedTitle);
      if (phone) await expectPageTargets(page);

      // When / Then: the delete dialog
      await chooseAction(page, archivedTitle, 'Delete permanently');
      await expectDialogFits(
        page,
        page.getByRole('dialog', { name: `Delete "${archivedTitle}" permanently?` }),
        phone,
      );
    }
  });

  test('a long editor never hides the focus, has large targets and honours reduced motion', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    await page.setViewportSize({ width: 768, height: 600 });
    const { api, workspace } = await ownerWithWorkspace(page, request, baseURL);
    const titles = Array.from({ length: SLIDE_COUNT }, (_, index) => `Slide number ${index + 1}`);
    const deck = await seedPresentation(
      api,
      workspace.id,
      titles.map((title) => ({ title })),
      uniquePresentationTitle(),
    );
    const image = await uploadImageByApi(api, workspace.id, LANDSCAPE_IMAGE);
    await updateSlideByApi(api, workspace.id, deck, deck.slideIds[0] ?? '', {
      imageId: image.id,
      imageAlt: 'Green hills',
    });
    await page.goto(deck.path);
    await expect(slideEntries(page)).toHaveCount(SLIDE_COUNT);
    const back = page.getByRole('link', { name: 'Back to library' });
    const remove = control(page, 'Remove image');
    await expect(remove).toBeVisible();

    // When / Then: from the top bar through the list into the editor panel, and back
    await walkTo(page, back);
    await walkTo(page, control(page, `Delete slide ${SLIDE_COUNT}`), {
      maxStops: 100,
      atEachStop: () => expectFocusNotObscured(page),
    });
    await walkTo(page, remove, { atEachStop: () => expectFocusNotObscured(page) });
    await walkTo(page, back, {
      key: 'Shift+Tab',
      maxStops: 100,
      atEachStop: () => expectFocusNotObscured(page),
    });

    // Then: targets at tablet and desktop
    for (const viewport of [TABLET, DESKTOP]) {
      await page.setViewportSize(viewport);
      for (const name of [
        /^Reorder slide \d+$/,
        /^Move slide \d+ up$/,
        /^Move slide \d+ down$/,
        /^Delete slide \d+$/,
        /^Duplicate slide \d+$/,
      ]) {
        const targets = page.getByRole('button', { name });
        await expect(targets).toHaveCount(SLIDE_COUNT);
        await expectTargets(targets);
      }
      await expectTargets(remove);
    }

    // When: a keyboard drag with reduced motion
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.reload();
    await expect(slideEntries(page)).toHaveCount(SLIDE_COUNT);
    await walkTo(page, control(page, 'Reorder slide 1'), {
      atEachStop: () => expectFocusNotObscured(page),
    });
    const dragged = page.locator('[data-dnd-dragging]');

    // Then: nothing on the list animates from each key press until its effect has arrived
    let animations = await watchListAnimations(page);
    await page.keyboard.press('Space');
    await expect(dragged).toHaveCSS('position', 'fixed');
    expect(await animations()).toEqual([]);
    animations = await watchListAnimations(page);
    await page.keyboard.press('ArrowDown');
    await expect(announced(page, 'Slide 1 is over position 2 of 12.')).toBeAttached();
    expect(await animations()).toEqual([]);
    animations = await watchListAnimations(page);
    await page.keyboard.press('Space');
    await expect(announced(page, 'Slide 1 moved to position 2 of 12.')).toBeAttached();
    await expect(dragged).toHaveCount(0);
    expect(await animations()).toEqual([]);
    await expect(slideButton(page, 2, 'Slide number 1')).toBeVisible();
  });
});
