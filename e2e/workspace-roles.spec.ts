import type { Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import { createSignedInHost } from './helpers/host';
import { addMember, apiActorOf, createWorkspace } from './support/workspaces';

async function expectNoManagementControls(page: Page): Promise<void> {
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: 'Invite someone' })).toHaveCount(0);
  await expect(main.getByRole('heading', { name: 'Pending invitations' })).toHaveCount(0);
  await expect(main.getByRole('combobox')).toHaveCount(0);
  await expect(main.getByRole('button', { name: /^Remove / })).toHaveCount(0);
}

test.describe('Roles on the members page @TEST', () => {
  test('a viewer sees no management controls and a role change applies on the next load', async ({
    page,
    request,
    baseURL,
    newClientContext,
  }) => {
    // Given
    const owner = await createSignedInHost(page, request);
    const api = apiActorOf(page, baseURL);
    const workspace = await createWorkspace(api);
    const setup = { api, workspace, outbox: request, newClientContext };
    const admin = await addMember(setup, 'admin');
    const viewer = await addMember(setup, 'viewer');
    const invitationRequests: string[] = [];
    viewer.page.on('request', (sent) => {
      if (sent.method() === 'GET' && /\/invitations(\/|$|\?)/.test(new URL(sent.url()).pathname)) {
        invitationRequests.push(sent.url());
      }
    });

    // When
    await viewer.page.goto(`/w/${workspace.id}/members`);
    const viewerMain = viewer.page.getByRole('main');

    // Then
    for (const [name, role] of [
      [owner.displayName, 'Owner'],
      [admin.displayName, 'Admin'],
      [viewer.displayName, 'Viewer'],
    ] as const) {
      await expect(viewerMain.getByRole('listitem').filter({ hasText: name })).toContainText(role);
    }
    await expectNoManagementControls(viewer.page);
    await expect(viewerMain.getByRole('button', { name: 'Leave workspace' })).toBeVisible();

    // When
    await viewer.page
      .getByRole('navigation', { name: 'Workspace' })
      .getByRole('link', { name: 'Settings' })
      .click();

    // Then
    await expect(viewer.page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
    await expect(
      viewerMain.getByRole('definition').filter({ hasText: workspace.name }),
    ).toBeVisible();
    await expect(viewerMain.getByRole('textbox')).toHaveCount(0);
    await expect(viewerMain.getByRole('button', { name: 'Transfer ownership' })).toHaveCount(0);
    await expect(viewerMain.getByRole('button', { name: 'Delete workspace' })).toHaveCount(0);

    // When
    await admin.page.goto(`/w/${workspace.id}/members`);
    const adminMain = admin.page.getByRole('main');
    await expect(
      adminMain.getByRole('listitem').filter({ hasText: viewer.displayName }),
    ).toBeVisible();

    // Then
    for (const name of [owner.displayName, admin.displayName]) {
      await expect(adminMain.getByLabel(`Role for ${name}`, { exact: true })).toHaveCount(0);
      await expect(adminMain.getByRole('button', { name: `Remove ${name}` })).toHaveCount(0);
    }

    // When
    await adminMain
      .getByLabel(`Role for ${viewer.displayName}`, { exact: true })
      .selectOption('editor');
    await adminMain.getByRole('button', { name: `Change role for ${viewer.displayName}` }).click();

    // Then
    await expect(
      admin.page.getByRole('status').filter({ hasText: `${viewer.displayName} is now Editor.` }),
    ).toBeVisible();

    // When
    await viewer.page.goto(`/w/${workspace.id}`);

    // Then
    await expect(viewer.page.getByText('Your role: Editor')).toBeVisible();
    await viewer.page
      .getByRole('banner')
      .getByRole('button', { name: workspace.name, exact: true })
      .click();
    await expect(
      viewer.page.getByRole('banner').getByRole('listitem').filter({ hasText: workspace.name }),
    ).toContainText('Editor');

    // When
    await viewer.page.goto(`/w/${workspace.id}/members`);
    await expect(
      viewerMain.getByRole('listitem').filter({ hasText: viewer.displayName }),
    ).toContainText('Editor');

    // Then
    await expectNoManagementControls(viewer.page);
    expect(invitationRequests).toEqual([]);
  });
});
