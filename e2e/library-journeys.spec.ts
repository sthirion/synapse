import type { Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import { createSignedInHost } from './helpers/host';
import { field, slideButton, slideEntries } from './support/editor';
import { DESKTOP } from './support/layout';
import {
  actionsButton,
  addSlideByApi,
  announced,
  archivePresentationByApi,
  card,
  chooseAction,
  createPresentationByApi,
  expectImageLoaded,
  LANDSCAPE_IMAGE,
  pageHeading,
  storedImages,
  uniquePresentationTitle,
  updateSlideByApi,
  uploadImageByApi,
  workspaceLink,
} from './support/presentations';
import {
  addMember,
  apiActorOf,
  callApi,
  createWorkspace,
  ownerWithWorkspace,
  personalWorkspaceId,
  WRITE_METHODS,
  type ApiActor,
} from './support/workspaces';

const ALT = 'Green hills under a yellow sun';

/** A presentation whose first slide holds the landscape image with alt text. */
async function seedWithImage(actor: ApiActor, workspaceId: string, title: string) {
  const created = await createPresentationByApi(actor, workspaceId, title);
  const image = await uploadImageByApi(actor, workspaceId, LANDSCAPE_IMAGE);
  const slideId = created.slides[0]?.id ?? '';
  const { version } = await updateSlideByApi(actor, workspaceId, created, slideId, {
    config: { title: 'Cover', body: '' },
    imageId: image.id,
    imageAlt: ALT,
    imageDecorative: false,
  });
  return { id: created.id, version };
}

function slideImage(page: Page) {
  return page.getByRole('region', { name: 'Preview' }).getByRole('img', { name: ALT });
}

test.describe('Library journeys @TEST', () => {
  test.use({ viewport: DESKTOP });

  test('a host duplicates, copies, archives, restores and deletes a presentation', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    await createSignedInHost(page, request);
    const api = apiActorOf(page, baseURL);
    const team = await createWorkspace(api);
    const personalId = await personalWorkspaceId(api);
    const title = uniquePresentationTitle();
    const original = await seedWithImage(api, personalId, title);
    await addSlideByApi(api, personalId, original);
    const copyTitle = `Copy of ${title}`;
    const headings = page.getByRole('main').getByRole('heading', { level: 2 });
    await page.goto(`/w/${personalId}`);

    // When: duplicate
    await chooseAction(page, title, 'Duplicate');

    // Then
    await expect(announced(page, `"${copyTitle}" created.`)).toBeVisible();
    await expect(card(page, copyTitle)).toContainText('2 slides');

    // When
    await page.getByRole('main').getByRole('link', { name: copyTitle, exact: true }).click();

    // Then
    await expectImageLoaded(slideImage(page));
    const duplicatePath = new URL(page.url()).pathname;
    const duplicateImage = (await slideImage(page).getAttribute('src')) ?? '';

    // When: copy to the team workspace
    await page.getByRole('link', { name: 'Back to library' }).click();
    await chooseAction(page, title, 'Copy to workspace');
    const dialog = page.getByRole('dialog', { name: 'Copy to another workspace' });

    // Then: only the other workspace is offered
    const target = dialog.getByRole('radio', { name: new RegExp(`^${team.name}`) });
    await expect(target).toBeVisible();
    await expect(dialog.getByRole('radio')).toHaveCount(1);

    // When
    await target.check();
    await dialog.getByRole('button', { name: 'Copy', exact: true }).click();

    // Then
    await expect(announced(page, `Copied to ${team.name}.`)).toBeVisible();
    const openCopy = page.getByRole('link', { name: 'Open the copy' });
    await expect(openCopy).toBeVisible();
    await expect(headings).toHaveCount(2);

    // When
    await openCopy.click();

    // Then: the copy has its own file in the team workspace
    await expect(page).toHaveURL(new RegExp(`/w/${team.id}/p/[^/]+$`));
    await expectImageLoaded(slideImage(page));
    const copyImage = (await slideImage(page).getAttribute('src')) ?? '';
    expect(copyImage).toMatch(new RegExp(`^/api/workspaces/${team.id}/images/`));
    const served = await page.request.get(copyImage);
    expect(served.status()).toBe(200);
    expect(served.headers()['content-type']).toBe('image/webp');
    expect(storedImages(team.id)).toHaveLength(1);
    const copyImageId = copyImage.split('/').at(-1) ?? '';
    await expect(
      callApi(api, 'GET', `/api/workspaces/${personalId}/images/${copyImageId}`),
    ).rejects.toMatchObject({ status: 404, code: 'image_not_found' });

    // When: archive the original
    await page.goto(`/w/${personalId}`);
    await chooseAction(page, title, 'Archive');

    // Then
    await expect(announced(page, `"${title}" moved to the archive.`)).toBeVisible();
    await expect(card(page, title)).toHaveCount(0);

    // When
    await workspaceLink(page, 'Archive').click();

    // Then
    await expect(card(page, title)).toContainText('Archived ');

    // When
    await chooseAction(page, title, 'Restore');

    // Then
    await expect(announced(page, `"${title}" restored to the library.`)).toBeVisible();
    await workspaceLink(page, 'Library').click();
    await expect(card(page, title)).toBeVisible();

    // When: archive again and delete for good
    await chooseAction(page, title, 'Archive');
    await expect(announced(page, `"${title}" moved to the archive.`)).toBeVisible();
    await workspaceLink(page, 'Archive').click();
    await chooseAction(page, title, 'Delete permanently');
    await page
      .getByRole('dialog', { name: `Delete "${title}" permanently?` })
      .getByRole('button', { name: 'Delete permanently' })
      .click();

    // Then
    await expect(announced(page, `"${title}" was deleted.`)).toBeVisible();
    await expect(page.getByText('The archive is empty.')).toBeVisible();
    await workspaceLink(page, 'Library').click();
    await expect(card(page, copyTitle)).toBeVisible();
    await expect(card(page, title)).toHaveCount(0);
    await page.goto(`/w/${personalId}/p/${original.id}`);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Presentation not found' }),
    ).toBeVisible();

    // Then: the duplicate keeps its image
    expect((await page.request.get(duplicateImage)).status()).toBe(200);
    await page.goto(duplicatePath);
    await expectImageLoaded(slideImage(page));
  });

  test('a viewer reads the library, archive and editor and cannot change anything', async ({
    page,
    request,
    baseURL,
    newClientContext,
  }) => {
    // Given
    const { api, workspace } = await ownerWithWorkspace(page, request, baseURL);
    const viewer = await addMember({ api, workspace, outbox: request, newClientContext }, 'viewer');
    const title = uniquePresentationTitle();
    const active = await seedWithImage(api, workspace.id, title);
    await addSlideByApi(api, workspace.id, active);
    const oldTitle = uniquePresentationTitle('Old');
    const old = await createPresentationByApi(api, workspace.id, oldTitle);
    await archivePresentationByApi(api, workspace.id, old.id);
    const view = viewer.page;
    const main = view.getByRole('main');
    const writes: string[] = [];
    view.on('request', (sent) => {
      if (WRITE_METHODS.has(sent.method())) writes.push(`${sent.method()} ${sent.url()}`);
    });
    async function expectReadOnlyList(
      heading: 'Presentations' | 'Archive',
      name: string,
      slides: string,
      line: string,
    ): Promise<void> {
      await expect(pageHeading(view, heading)).toBeVisible();
      await expect(card(view, name)).toContainText(slides);
      await expect(card(view, name)).toContainText(line);
      await expect(main.getByRole('link', { name, exact: true })).toBeVisible();
      await expect(main.getByLabel('Search presentations')).toBeVisible();
      await expect(main.getByLabel('Sort by')).toBeVisible();
      await expect(view.getByRole('button', { name: 'New presentation' })).toHaveCount(0);
      await expect(actionsButton(view, name)).toHaveCount(0);
      await expect(view.getByRole('button', { name: /^Actions for / })).toHaveCount(0);
    }
    async function expectNoEditControls(): Promise<void> {
      await expect(view.getByText('You can view this presentation.')).toBeVisible();
      await expect(field(view, 'Presentation title')).toHaveCount(0);
      await expect(main.getByRole('textbox')).toHaveCount(0);
      await expect(
        main.getByRole('button', { name: /^(Add slide|Reorder|Move|Delete|Duplicate)/ }),
      ).toHaveCount(0);
      await expect(view.getByLabel('Add image')).toHaveCount(0);
      await expect(view.locator('.editor__status')).toHaveCount(0);
    }

    // The save status has no accessible name; the owner's editor shows that the selector finds it.
    await page.goto(`/w/${workspace.id}/p/${active.id}`);
    await expect(page.locator('.editor__status')).toHaveCount(1);

    // When / Then: library and archive
    await view.goto(`/w/${workspace.id}`);
    await expectReadOnlyList('Presentations', title, '2 slides', 'Edited ');
    await view.goto(`/w/${workspace.id}/archive`);
    await expectReadOnlyList('Archive', oldTitle, '1 slide', 'Archived ');

    // When: the active presentation
    await view.goto(`/w/${workspace.id}/p/${active.id}`);

    // Then
    await expect(view.getByRole('heading', { level: 1, name: title })).toBeVisible();
    await expect(slideEntries(view)).toHaveCount(2);
    await expectImageLoaded(slideImage(view));
    await expect(view.getByRole('tab', { name: 'Big screen' })).toBeVisible();
    await expectNoEditControls();

    // When
    await slideButton(view, 2, 'Untitled slide').click();
    await slideButton(view, 1, 'Cover').click();
    await view.getByRole('tab', { name: 'Phone' }).click();

    // Then
    await expect(view.getByRole('tab', { name: 'Phone' })).toHaveAttribute('aria-selected', 'true');
    await expectImageLoaded(slideImage(view));

    // When: the archived presentation
    await view.goto(`/w/${workspace.id}/p/${old.id}`);

    // Then
    await expect(view.getByText('This presentation is archived.')).toBeVisible();
    await expectNoEditControls();
    expect(writes).toEqual([]);
  });
});
