import { expect, test } from './helpers/fixtures';
import { confirmFromLink, newHostIdentity, signUpThroughUi, userMenuButton } from './helpers/host';
import { waitForMailLink } from './helpers/outbox';
import { WORKSPACE_HOME_URL } from './support/workspaces';

test.describe('Workspaces after sign-up @TEST', () => {
  test('a new host lands in the personal workspace through /w', async ({ page, request }) => {
    // Given
    const host = newHostIdentity();
    await signUpThroughUi(page, host);
    const link = await waitForMailLink(request, host.email, 'verify-email');
    const visited: string[] = [];
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) visited.push(new URL(frame.url()).pathname);
    });

    // When
    await confirmFromLink(page, link, host.password);

    // Then
    await expect(userMenuButton(page, host.displayName)).toBeVisible();
    await expect(page).toHaveURL(WORKSPACE_HOME_URL);
    expect(visited).toContain('/w');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Presentations', exact: true }),
    ).toBeVisible();
    const switcher = page
      .getByRole('banner')
      .getByRole('button', { name: 'Personal', exact: true });
    await expect(switcher).toBeVisible();

    // When
    await switcher.click();

    // Then
    const panelItems = page.locator('.workspace-switcher__panel').getByRole('listitem');
    await expect(panelItems).toHaveCount(1);
    await expect(panelItems.first()).toContainText('Personal');
    await expect(panelItems.first()).toContainText('Owner');
    await expect(
      page.getByRole('banner').getByRole('link', { name: 'Create workspace' }),
    ).toBeVisible();
    const subNavigation = page.getByRole('navigation', { name: 'Workspace' });
    await expect(subNavigation.getByRole('link')).toHaveText(['Library', 'Archive']);
    await expect(subNavigation.getByRole('link', { name: 'Members' })).toHaveCount(0);
    await expect(subNavigation.getByRole('link', { name: 'Settings' })).toHaveCount(0);
  });

  test('a signed-out visitor who opens /w lands on sign-in with next set', async ({ page }) => {
    // Given
    const visitorPage = page;

    // When
    await visitorPage.goto('/w');

    // Then
    await expect(visitorPage).toHaveURL(/\/signin\?next=%2Fw$/);
    await expect(visitorPage.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
  });
});
