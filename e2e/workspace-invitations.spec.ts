import { expect, test } from './helpers/fixtures';
import { createSignedInHost, userMenuButton } from './helpers/host';
import { uniqueDisplayName, uniqueEmail, uniquePassword } from './helpers/identity';
import { waitForMailLink } from './helpers/outbox';
import {
  apiActorOf,
  createWorkspace,
  inviteByApi,
  neverIssuedToken,
  uniqueWorkspaceName,
  WORKSPACE_HOME_URL,
  workspaceIdOf,
} from './support/workspaces';

const INVALID_HEADING = 'This invitation link is not valid';

function tokenOf(link: string): string {
  const token = new URL(link).pathname.split('/').at(-1);
  if (!token) throw new Error('The invitation link has no token.');
  return token;
}

test.describe('Invitation journeys @TEST', () => {
  test('an owner invites a new address, who signs up from the link, verifies, returns and joins', async ({
    page,
    request,
    baseURL,
    newClientContext,
  }) => {
    // Given
    const owner = await createSignedInHost(page, request);
    const workspaceName = uniqueWorkspaceName();
    const inviteeEmail = uniqueEmail();
    const inviteeName = uniqueDisplayName();
    await page.goto('/workspaces/new');
    await page.getByLabel('Workspace name').fill(workspaceName);
    await page.getByRole('button', { name: 'Create workspace' }).click();
    await expect(page).toHaveURL(WORKSPACE_HOME_URL);
    const workspaceId = workspaceIdOf(page);
    await page
      .getByRole('navigation', { name: 'Workspace' })
      .getByRole('link', { name: 'Members' })
      .click();
    await expect(page.getByRole('heading', { level: 1, name: 'Members' })).toBeVisible();

    // When
    await page.getByLabel('Email', { exact: true }).fill(inviteeEmail);
    await page.getByLabel('Role', { exact: true }).selectOption('editor');
    await page.getByRole('button', { name: 'Send invitation' }).click();

    // Then
    await expect(
      page.getByRole('status').filter({ hasText: `Invitation sent to ${inviteeEmail}.` }),
    ).toBeVisible();
    const pending = page.getByRole('region', { name: 'Pending invitations' });
    await expect(pending).toContainText(inviteeEmail);

    // Given
    const link = await waitForMailLink(request, inviteeEmail, 'workspace-invitation');
    const token = tokenOf(link);
    const inviteePage = await (await newClientContext()).newPage();

    // When
    await inviteePage.goto(link);

    // Then
    await expect(
      inviteePage.getByRole('heading', { level: 1, name: `Join ${workspaceName}` }),
    ).toBeVisible();
    await expect(
      inviteePage.getByText(`${owner.displayName} invited you to join as Editor.`),
    ).toBeVisible();

    // When
    await inviteePage.getByRole('main').getByRole('link', { name: 'Create account' }).click();

    // Then
    await expect(inviteePage).toHaveURL(
      new URL(`/signup?next=${encodeURIComponent(`/invite/${token}`)}`, baseURL).toString(),
    );
    await expect(inviteePage.getByLabel('Email')).toHaveValue(inviteeEmail);
    expect(inviteePage.url()).not.toContain(inviteeEmail);
    expect(inviteePage.url()).not.toContain(encodeURIComponent(inviteeEmail));

    // When
    await inviteePage.getByLabel('Display name').fill(inviteeName);
    await inviteePage.getByLabel('Password', { exact: true }).fill(uniquePassword());
    await inviteePage.getByRole('button', { name: 'Create account' }).click();
    await expect(inviteePage).toHaveURL(/\/signup\/check-email$/);
    await inviteePage.goto(await waitForMailLink(request, inviteeEmail, 'verify-email'));

    // Then
    await expect(inviteePage).toHaveURL(new URL(`/invite/${token}`, baseURL).toString());
    await expect(userMenuButton(inviteePage, inviteeName)).toBeVisible();

    // When
    await inviteePage.getByRole('button', { name: 'Join workspace' }).click();

    // Then
    await expect(inviteePage).toHaveURL(new URL(`/w/${workspaceId}`, baseURL).toString());
    await expect(inviteePage.getByText('Your role: Editor')).toBeVisible();
    await inviteePage
      .getByRole('banner')
      .getByRole('button', { name: workspaceName, exact: true })
      .click();
    await expect(
      inviteePage.getByRole('banner').getByRole('listitem').filter({ hasText: workspaceName }),
    ).toBeVisible();

    // When
    await page.reload();

    // Then
    await expect(page.getByLabel(`Role for ${inviteeName}`, { exact: true })).toHaveValue('editor');
    await expect(pending).toContainText('No pending invitations.');
    await expect(pending).not.toContainText(inviteeEmail);

    // When
    await inviteePage.goto(link);

    // Then
    await expect(
      inviteePage.getByRole('heading', { level: 1, name: INVALID_HEADING }),
    ).toBeVisible();
  });

  test('another signed-in account signs out, declines, and the link is spent', async ({
    page,
    request,
    baseURL,
    newClientContext,
  }) => {
    // Given
    await createSignedInHost(page, request);
    const owner = apiActorOf(page, baseURL);
    const workspace = await createWorkspace(owner);
    const invitedEmail = uniqueEmail();
    await inviteByApi(owner, workspace.id, invitedEmail, 'viewer');
    const link = await waitForMailLink(request, invitedEmail, 'workspace-invitation');
    await page.goto(`/w/${workspace.id}/members`);
    const pending = page.getByRole('region', { name: 'Pending invitations' });
    await expect(pending).toContainText(invitedEmail);
    const otherPage = await (await newClientContext()).newPage();
    const other = await createSignedInHost(otherPage, request);
    const main = otherPage.getByRole('main');

    // When
    await otherPage.goto(link);

    // Then
    await expect(
      main.getByText(
        `This invitation was sent to ${invitedEmail}. You are signed in as ${other.email}.`,
      ),
    ).toBeVisible();
    await expect(userMenuButton(otherPage, other.displayName)).toBeVisible();
    await expect(main.getByRole('button', { name: 'Join workspace' })).toHaveCount(0);
    await expect(main.getByRole('button', { name: 'Decline' })).toHaveCount(0);

    // When
    await main.getByRole('button', { name: 'Sign out' }).click();

    // Then
    await expect(otherPage).toHaveURL(new URL(`/invite/${tokenOf(link)}`, baseURL).toString());
    await expect(main.getByRole('link', { name: 'Sign in' })).toBeVisible();
    await expect(main.getByRole('link', { name: 'Create account' })).toBeVisible();

    // When
    await main.getByRole('button', { name: 'Decline' }).click();
    await otherPage
      .getByRole('dialog', { name: `Decline the invitation to ${workspace.name}?` })
      .getByRole('button', { name: 'Decline invitation' })
      .click();

    // Then
    await expect(
      otherPage.getByRole('status').filter({
        hasText: `You declined the invitation to ${workspace.name}.`,
      }),
    ).toBeVisible();

    // When
    await otherPage.goto(link);

    // Then
    await expect(otherPage.getByRole('heading', { level: 1, name: INVALID_HEADING })).toBeVisible();

    // When
    await page.reload();

    // Then
    await expect(pending).toContainText('No pending invitations.');
    await expect(pending).not.toContainText(invitedEmail);
  });

  test('a token that was never issued shows the invalid-link page with no invitation data', async ({
    page,
  }) => {
    // Given
    const token = neverIssuedToken();

    // When
    await page.goto(`/invite/${token}`);

    // Then
    const main = page.getByRole('main');
    await expect(page.getByRole('heading', { level: 1, name: INVALID_HEADING })).toBeVisible();
    await expect(main.getByRole('link', { name: 'Go to the home page' })).toBeVisible();
    await expect(main).not.toContainText('invited you to join');
    await expect(main).not.toContainText('Invited email');
    await expect(page.getByRole('heading', { level: 1, name: /^Join / })).toHaveCount(0);
  });
});
