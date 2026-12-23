import type { Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import { createSignedInHost } from './helpers/host';
import {
  actionsButton,
  alerted,
  announced,
  archiveByApi,
  card,
  chooseAction,
  createByApi,
  deleteByApi,
  pageHeading,
  renameByApi,
  restoreByApi,
} from './support/presentations';
import {
  addMember,
  apiActorOf,
  createWorkspace,
  personalWorkspaceId,
  type ApiActor,
  type WorkspaceRef,
} from './support/workspaces';

const PAGE_SIZE = 50;

interface Setup {
  readonly api: ApiActor;
  readonly workspace: WorkspaceRef;
}

/** A new host with a new organization workspace. */
async function ownerWithWorkspace(
  page: Page,
  request: Parameters<typeof createSignedInHost>[1],
  baseURL: string | undefined,
): Promise<Setup> {
  await createSignedInHost(page, request);
  const api = apiActorOf(page, baseURL);
  return { api, workspace: await createWorkspace(api) };
}

function workspaceNav(page: Page) {
  return page.getByRole('navigation', { name: 'Workspace' });
}

test.describe('Presentation library journeys @TEST', () => {
  test('a host creates, renames, duplicates, archives, restores and deletes a presentation', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    const { workspace } = await ownerWithWorkspace(page, request, baseURL);
    const libraryUrl = new URL(`/w/${workspace.id}`, baseURL).toString();
    await page.goto(libraryUrl);

    // Then
    await expect(pageHeading(page, 'Presentations')).toBeVisible();
    await expect(page).toHaveTitle(`Library - ${workspace.name} - Synapse`);
    await expect(workspaceNav(page).getByRole('link', { name: 'Library' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.getByText('There are no presentations here yet.')).toBeVisible();

    // When
    await page.getByRole('button', { name: 'Create your first presentation' }).click();

    // Then
    await expect(page).toHaveURL(new RegExp(`/w/${workspace.id}/p/[^/]+$`));

    // When
    await page.goto(libraryUrl);
    const cards = page.getByRole('main').getByRole('listitem').filter({ hasText: 'slide' });
    await expect(cards).toHaveCount(1);
    const created = (await cards.getByRole('heading', { level: 2 }).textContent()) ?? '';
    await chooseAction(page, created, 'Rename');
    const rename = page.getByRole('dialog', { name: 'Rename presentation' });
    await expect(rename.getByLabel('Title')).toHaveValue(created);
    await rename.getByLabel('Title').fill('Quiz night');
    await rename.getByRole('button', { name: 'Save' }).click();

    // Then
    await expect(announced(page, 'Presentation renamed.')).toBeVisible();
    await expect(rename).toBeHidden();
    await expect(card(page, 'Quiz night')).toContainText('slide');
    await expect(card(page, 'Quiz night').locator('time')).toHaveAttribute(
      'datetime',
      /^\d{4}-\d{2}-\d{2}T/,
    );
    await expect(actionsButton(page, 'Quiz night')).toBeFocused();

    // When
    await chooseAction(page, 'Quiz night', 'Duplicate');

    // Then
    await expect(announced(page, '"Copy of Quiz night" created.')).toBeVisible();
    await expect(card(page, 'Copy of Quiz night')).toBeVisible();
    await expect(actionsButton(page, 'Quiz night')).toBeFocused();
    await expect(page.getByRole('button', { name: 'Delete permanently', exact: true })).toHaveCount(
      0,
    );

    // When
    await chooseAction(page, 'Quiz night', 'Archive');

    // Then
    await expect(announced(page, '"Quiz night" moved to the archive.')).toBeVisible();
    await expect(card(page, 'Quiz night')).toHaveCount(0);
    await expect(pageHeading(page, 'Presentations')).toBeFocused();

    // When
    await workspaceNav(page).getByRole('link', { name: 'Archive' }).click();

    // Then
    await expect(pageHeading(page, 'Archive')).toBeVisible();
    await expect(page).toHaveTitle(`Archive - ${workspace.name} - Synapse`);
    await expect(card(page, 'Quiz night')).toContainText('Archived');

    // When
    await chooseAction(page, 'Quiz night', 'Restore');

    // Then
    await expect(announced(page, '"Quiz night" restored to the library.')).toBeVisible();
    await expect(page.getByText('The archive is empty.')).toBeVisible();
    await expect(pageHeading(page, 'Archive')).toBeFocused();

    // When
    await workspaceNav(page).getByRole('link', { name: 'Library' }).click();
    await chooseAction(page, 'Quiz night', 'Archive');
    await expect(announced(page, '"Quiz night" moved to the archive.')).toBeVisible();
    await workspaceNav(page).getByRole('link', { name: 'Archive' }).click();
    await chooseAction(page, 'Quiz night', 'Delete permanently');
    const dialog = page.getByRole('dialog', { name: 'Delete "Quiz night" permanently?' });
    await expect(dialog).toContainText(
      'Its slides and images are removed for everyone in this workspace. This cannot be undone.',
    );
    await dialog.getByRole('button', { name: 'Delete permanently' }).click();

    // Then
    await expect(announced(page, '"Quiz night" was deleted.')).toBeVisible();
    await expect(page.getByText('The archive is empty.')).toBeVisible();
    await expect(pageHeading(page, 'Archive')).toBeFocused();
    await page.reload();
    await expect(page.getByText('The archive is empty.')).toBeVisible();
  });

  test('a host copies a presentation to another workspace and finds it there', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    const { api, workspace } = await ownerWithWorkspace(page, request, baseURL);
    const personalId = await personalWorkspaceId(api);
    await createByApi(api, workspace.id, 'Travel quiz');
    await page.goto(`/w/${workspace.id}`);

    // When
    await chooseAction(page, 'Travel quiz', 'Copy to workspace');
    const dialog = page.getByRole('dialog', { name: 'Copy to another workspace' });

    // Then
    await expect(dialog.getByRole('radio')).toHaveCount(1);
    await expect(dialog.getByRole('radio', { name: /^Personal/ })).not.toBeChecked();

    // When
    await dialog.getByRole('button', { name: 'Copy', exact: true }).click();

    // Then
    await expect(dialog.getByRole('alert')).toContainText('Choose a workspace.');

    // When
    await dialog.getByRole('radio', { name: /^Personal/ }).check();
    await dialog.getByRole('button', { name: 'Copy', exact: true }).click();

    // Then
    await expect(announced(page, 'Copied to Personal.')).toBeVisible();
    await expect(actionsButton(page, 'Travel quiz')).toBeFocused();
    await expect(page.getByRole('main').getByRole('heading', { level: 2 })).toHaveCount(1);
    await expect(page.getByRole('link', { name: 'Open the copy' })).toHaveAttribute(
      'href',
      new RegExp(`^/w/${personalId}/p/[^/]+$`),
    );

    // When
    await page.goto(`/w/${personalId}`);

    // Then
    await expect(page.getByRole('main').getByRole('heading', { level: 2 })).toHaveText([
      /Travel quiz/,
    ]);
  });

  test('search and sort are kept in the URL through a reload and Back from the editor', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    const { api, workspace } = await ownerWithWorkspace(page, request, baseURL);
    for (const title of ['Bravo round', 'Alpha round', 'Charlie talk']) {
      await createByApi(api, workspace.id, title);
    }
    await page.goto(`/w/${workspace.id}?sort=size`);
    const titles = page.getByRole('main').getByRole('heading', { level: 2 });

    // Then
    await expect(titles).toHaveText(['Charlie talk', 'Alpha round', 'Bravo round']);
    await expect(page).toHaveURL(new URL(`/w/${workspace.id}`, baseURL).toString());

    // When
    await page.getByLabel('Sort by').selectOption({ label: 'Title (A to Z)' });
    await page.getByLabel('Search presentations').fill('round');

    // Then
    await expect(announced(page, '2 presentations found')).toBeVisible();
    await expect(titles).toHaveText(['Alpha round', 'Bravo round']);
    await expect(page).toHaveURL(/\?q=round&sort=title$/);

    // When
    await page.reload();

    // Then
    await expect(page.getByLabel('Search presentations')).toHaveValue('round');
    await expect(titles).toHaveText(['Alpha round', 'Bravo round']);

    // When
    await page.getByRole('link', { name: 'Alpha round', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/w/${workspace.id}/p/[^/]+$`));
    await page.goBack();

    // Then
    await expect(page).toHaveURL(/\?q=round&sort=title$/);
    await expect(page.getByLabel('Sort by')).toHaveValue('title');
    await expect(titles).toHaveText(['Alpha round', 'Bravo round']);

    // When
    await page.getByLabel('Search presentations').fill('zzz');

    // Then
    await expect(page.getByText('No presentations match "zzz".')).toBeVisible();

    // When
    await page.getByRole('button', { name: 'Clear search' }).click();

    // Then
    await expect(titles).toHaveCount(3);
    await expect(page.getByLabel('Search presentations')).toBeFocused();
    await expect(page).toHaveURL(/\?sort=title$/);
  });

  test('Load more appends the next page and focuses its first title', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    const { api, workspace } = await ownerWithWorkspace(page, request, baseURL);
    for (let index = 0; index <= PAGE_SIZE; index += 1) {
      await createByApi(api, workspace.id, `Deck ${String(index).padStart(2, '0')}`);
    }
    await page.goto(`/w/${workspace.id}?sort=title`);
    const titles = page.getByRole('main').getByRole('heading', { level: 2 });
    await expect(titles).toHaveCount(PAGE_SIZE);

    // When
    await page.getByRole('button', { name: 'Load more' }).click();

    // Then
    await expect(titles).toHaveCount(PAGE_SIZE + 1);
    await expect(page.getByRole('link', { name: `Deck ${PAGE_SIZE}`, exact: true })).toBeFocused();
    await expect(page.getByRole('button', { name: 'Load more' })).toHaveCount(0);
  });

  test('changes made by someone else are explained in the rename, archive and delete actions', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    const { api, workspace } = await ownerWithWorkspace(page, request, baseURL);
    const renamed = await createByApi(api, workspace.id, 'Shared deck');
    const gone = await createByApi(api, workspace.id, 'Vanishing deck');
    const restored = await createByApi(api, workspace.id, 'Returning deck');
    await archiveByApi(api, workspace.id, restored.id);
    await page.goto(`/w/${workspace.id}`);
    await chooseAction(page, 'Shared deck', 'Rename');
    const rename = page.getByRole('dialog', { name: 'Rename presentation' });
    await rename.getByLabel('Title').fill('My title');
    await renameByApi(api, workspace.id, renamed, 'Their title');

    // When
    await rename.getByRole('button', { name: 'Save' }).click();

    // Then
    await expect(rename.getByRole('alert')).toContainText(
      'Someone changed this presentation meanwhile. Check the title and save again.',
    );
    await expect(rename.getByLabel('Title')).toHaveValue('My title');

    // When
    await rename.getByRole('button', { name: 'Save' }).click();

    // Then
    await expect(announced(page, 'Presentation renamed.')).toBeVisible();
    await expect(card(page, 'My title')).toBeVisible();

    // Given
    await expect(card(page, 'Vanishing deck')).toBeVisible();
    await archiveByApi(api, workspace.id, gone.id);
    await deleteByApi(api, workspace.id, gone.id);

    // When
    await chooseAction(page, 'Vanishing deck', 'Archive');

    // Then
    await expect(alerted(page, 'This presentation no longer exists.')).toBeVisible();
    await expect(card(page, 'Vanishing deck')).toHaveCount(0);

    // Given
    await page.goto(`/w/${workspace.id}/archive`);
    await chooseAction(page, 'Returning deck', 'Delete permanently');
    const dialog = page.getByRole('dialog', { name: 'Delete "Returning deck" permanently?' });
    await restoreByApi(api, workspace.id, restored.id);

    // When
    await dialog.getByRole('button', { name: 'Delete permanently' }).click();

    // Then
    await expect(dialog).toBeHidden();
    await expect(
      alerted(page, 'This presentation was restored to the library, so it was not deleted.'),
    ).toBeVisible();
    await expect(page.getByText('The archive is empty.')).toBeVisible();
  });

  test('a viewer reads both pages but is offered no way to change anything', async ({
    page,
    request,
    baseURL,
    newClientContext,
  }) => {
    // Given
    const { api, workspace } = await ownerWithWorkspace(page, request, baseURL);
    await createByApi(api, workspace.id, 'Open deck');
    const old = await createByApi(api, workspace.id, 'Old deck');
    await archiveByApi(api, workspace.id, old.id);
    const viewer = await addMember({ api, workspace, outbox: request, newClientContext }, 'viewer');
    const main = viewer.page.getByRole('main');
    const writes: string[] = [];
    viewer.page.on('request', (sent) => {
      if (sent.method() !== 'GET' && sent.url().includes('/presentations')) writes.push(sent.url());
    });

    for (const [path, heading, title] of [
      [`/w/${workspace.id}`, 'Presentations', 'Open deck'],
      [`/w/${workspace.id}/archive`, 'Archive', 'Old deck'],
    ] as const) {
      // When
      await viewer.page.goto(path);

      // Then
      await expect(pageHeading(viewer.page, heading)).toBeVisible();
      await expect(card(viewer.page, title)).toContainText('1 slide');
      await expect(main.getByRole('link', { name: title, exact: true })).toBeVisible();
      await expect(main.getByLabel('Search presentations')).toBeVisible();
      await expect(main.getByLabel('Sort by')).toBeVisible();
      await expect(main.getByRole('button')).toHaveCount(0);
    }
    expect(writes).toEqual([]);
  });

  test('a host who is not a member sees not found and no presentation is requested', async ({
    page,
    request,
    baseURL,
    newClientContext,
  }) => {
    // Given
    const { workspace } = await ownerWithWorkspace(page, request, baseURL);
    const stranger = await (await newClientContext()).newPage();
    await createSignedInHost(stranger, request);
    const listed: string[] = [];
    stranger.on('request', (sent) => {
      if (sent.url().includes(`${workspace.id}/presentations`)) listed.push(sent.url());
    });

    for (const path of [`/w/${workspace.id}`, `/w/${workspace.id}/archive`]) {
      // When
      await stranger.goto(path);

      // Then
      await expect(
        stranger.getByRole('heading', { level: 1, name: 'Workspace not found' }),
      ).toBeVisible();
    }
    expect(listed).toEqual([]);
  });
});
