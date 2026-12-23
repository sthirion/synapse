import { expect, test } from './helpers/fixtures';
import { createSignedInHost } from './helpers/host';
import { waitForMessages } from './helpers/outbox';
import { addMember, apiActorOf, createWorkspace, expectRoleInSwitcher } from './support/workspaces';

test.describe('Account deletion with a shared workspace @TEST', () => {
  test('is blocked while the owner has a member, then allowed after the ownership transfer', async ({
    page,
    request,
    baseURL,
    newClientContext,
  }) => {
    // Given
    const owner = await createSignedInHost(page, request);
    const api = apiActorOf(page, baseURL);
    const workspace = await createWorkspace(api);
    const member = await addMember({ api, workspace, outbox: request, newClientContext }, 'admin');
    await page.goto('/account');
    await page.getByRole('button', { name: 'Delete account' }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete your account?' });

    // Then
    await expect(
      dialog.getByRole('heading', { name: 'These workspaces block the deletion' }),
    ).toBeVisible();
    await expect(dialog.getByRole('listitem').filter({ hasText: workspace.name })).toContainText(
      '2 members',
    );
    await expect(
      dialog.getByRole('link', { name: `Settings of ${workspace.name}` }),
    ).toHaveAttribute('href', `/w/${workspace.id}/settings`);
    await expect(dialog.getByRole('button', { name: 'Delete my account' })).toBeDisabled();

    // When
    await dialog.getByLabel('Password', { exact: true }).fill(owner.password);
    await dialog.getByLabel('Password', { exact: true }).press('Enter');

    // Then
    await expect(page).toHaveURL(/\/account$/);
    await expect(dialog).toBeVisible();
    expect(await waitForMessages(request, owner.email, 'account-deleted', { minCount: 0 })).toEqual(
      [],
    );

    // When
    await dialog.getByRole('link', { name: `Settings of ${workspace.name}` }).click();
    await page
      .getByLabel('New owner')
      .selectOption({ label: `${member.displayName} (${member.email})` });
    await page.getByRole('button', { name: 'Transfer ownership' }).click();
    await page
      .getByRole('dialog', { name: `Transfer ownership to ${member.displayName}?` })
      .getByRole('button', { name: 'Confirm transfer' })
      .click();

    // Then
    await expect(
      page.getByRole('status').filter({ hasText: `${member.displayName} is now the owner.` }),
    ).toBeVisible();
    await expect(page.getByText('Only the owner can change these settings.')).toBeVisible();
    await expect(page.getByRole('main').getByRole('textbox')).toHaveCount(0);

    // When
    await page.goto('/account');
    await page.getByRole('button', { name: 'Delete account' }).click();

    // Then
    await expect(dialog.getByRole('button', { name: 'Delete my account' })).toBeEnabled();
    await expect(
      dialog.getByRole('heading', { name: 'These workspaces block the deletion' }),
    ).toHaveCount(0);

    // When
    await dialog.getByLabel('Password', { exact: true }).fill(owner.password);
    await dialog.getByRole('button', { name: 'Delete my account' }).click();

    // Then
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByText('Your account has been deleted.')).toBeVisible();
    await expect(page.getByRole('banner').getByRole('link', { name: 'Sign in' })).toBeVisible();
    expect(await waitForMessages(request, owner.email, 'account-deleted')).toHaveLength(1);

    // When
    await member.page.goto(`/w/${workspace.id}/members`);

    // Then
    const memberMain = member.page.getByRole('main');
    await expect(
      memberMain.getByRole('listitem').filter({ hasText: member.displayName }),
    ).toBeVisible();
    await expect(
      memberMain.getByRole('listitem').filter({ hasText: owner.displayName }),
    ).toHaveCount(0);

    // When
    await member.page.goto(`/w/${workspace.id}`);

    // Then
    await expectRoleInSwitcher(member.page, workspace.name, 'Owner');
  });
});
