import type { Locator, Page } from '@playwright/test';
import { expect, test } from './helpers/fixtures';
import { createSignedInHost } from './helpers/host';
import { uniqueEmail } from './helpers/identity';
import { waitForMailLink } from './helpers/outbox';
import { collectTabStops, type TabStop } from './support/accessibility';
import {
  addMember,
  apiActorOf,
  createWorkspace,
  expectRoleInSwitcher,
  inviteByApi,
  personalWorkspaceId,
} from './support/workspaces';

const MAX_TABS = 40;

/** Focus sits on a visible, non-inert element and never on the document body. */
async function expectFocusUsable(page: Page): Promise<void> {
  const problem = await page.evaluate(() => {
    const active = document.activeElement;
    if (!active || active === document.body) return 'the focus is on the body';
    if (!(active as HTMLElement).checkVisibility())
      return `a hidden <${active.localName}> has the focus`;
    if (active.closest('[inert]')) return `an inert <${active.localName}> has the focus`;
    return null;
  });
  expect(problem).toBeNull();
}

/** Presses Tab (or Shift+Tab) until `target` has the focus; every stop must be usable. */
async function tabTo(page: Page, target: Locator, key: 'Tab' | 'Shift+Tab' = 'Tab'): Promise<void> {
  await expect(target).toBeVisible();
  for (let index = 0; index < MAX_TABS; index += 1) {
    await page.keyboard.press(key);
    await expectFocusUsable(page);
    if (await target.evaluate((element) => element === document.activeElement)) return;
  }
  throw new Error(`${key} did not reach the target within ${MAX_TABS} presses.`);
}

async function focusIsInsideDialog(page: Page): Promise<boolean> {
  return page.evaluate(() => document.activeElement?.closest('dialog') != null);
}

test.describe('Workspace keyboard journeys @TEST', () => {
  test('the switcher opens, tabs through its items, closes with Escape and opens Personal', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    await createSignedInHost(page, request);
    const api = apiActorOf(page, baseURL);
    const workspace = await createWorkspace(api);
    const personalId = await personalWorkspaceId(api);
    await page.goto(`/w/${workspace.id}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Presentations' })).toBeVisible();
    const banner = page.getByRole('banner');
    const button = banner.getByRole('button', { name: workspace.name, exact: true });

    // When
    await tabTo(page, button);
    await page.keyboard.press('Enter');

    // Then
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    await expect(banner.locator('.workspace-switcher__panel').getByRole('listitem')).toHaveCount(2);

    // When
    const stops: TabStop[] = [];
    for (let index = 0; index < 3; index += 1) {
      stops.push(...(await collectTabStops(page, 1)));
      await expectFocusUsable(page);
    }

    // Then
    expect(stops[0]?.name).toContain('Personal');
    expect(stops[1]?.name).toContain(workspace.name);
    expect(stops[2]?.name).toBe('Create workspace');
    expect(stops.filter((stop) => !stop.hasVisibleFocus)).toEqual([]);

    // When
    await page.keyboard.press('Escape');

    // Then
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expect(button).toBeFocused();

    // When
    await page.keyboard.press('Enter');
    await expect(banner.locator('.workspace-switcher__panel').getByRole('listitem')).toHaveCount(2);
    await page.keyboard.press('Tab');
    await expect(banner.getByRole('link', { name: /^Personal/ })).toBeFocused();
    await page.keyboard.press('Enter');

    // Then
    await expect(page).toHaveURL(new URL(`/w/${personalId}`, baseURL).toString());
    await expect(banner.getByRole('button', { name: 'Personal', exact: true })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await expect(banner.locator('.workspace-switcher__panel').getByRole('listitem')).toHaveCount(0);
  });

  test('the owner invites, changes a role and removes a member with the keyboard only', async ({
    page,
    request,
    baseURL,
    newClientContext,
  }) => {
    // Given
    await createSignedInHost(page, request);
    const api = apiActorOf(page, baseURL);
    const workspace = await createWorkspace(api);
    const member = await addMember({ api, workspace, outbox: request, newClientContext }, 'viewer');
    const inviteeEmail = uniqueEmail();
    await page.goto(`/w/${workspace.id}/members`);
    const main = page.getByRole('main');
    const memberRow = main.getByRole('listitem').filter({ hasText: member.displayName });
    await expect(memberRow).toBeVisible();

    // When
    await tabTo(page, page.getByLabel('Email', { exact: true }));
    await page.keyboard.type(inviteeEmail);
    await tabTo(page, main.getByRole('button', { name: 'Send invitation' }));
    await page.keyboard.press('Enter');

    // Then
    await expect(
      page.getByRole('status').filter({ hasText: `Invitation sent to ${inviteeEmail}.` }),
    ).toBeVisible();

    // When
    const roleSelect = main.getByLabel(`Role for ${member.displayName}`, { exact: true });
    await tabTo(page, roleSelect, 'Shift+Tab');
    await page.keyboard.press('E');
    await tabTo(page, main.getByRole('button', { name: `Change role for ${member.displayName}` }));
    await page.keyboard.press('Enter');

    // Then
    await expect(
      page.getByRole('status').filter({ hasText: `${member.displayName} is now Editor.` }),
    ).toBeVisible();
    await expect(roleSelect).toHaveValue('editor');

    // When
    const removeButton = main.getByRole('button', { name: `Remove ${member.displayName}` });
    await tabTo(page, removeButton);
    await page.keyboard.press('Enter');

    // Then
    const dialog = page.getByRole('dialog', { name: `Remove ${member.displayName}?` });
    await expect(dialog).toBeVisible();
    expect(await focusIsInsideDialog(page)).toBe(true);

    // When
    await page.keyboard.press('Escape');

    // Then
    await expect(dialog).toHaveCount(0);
    await expect(removeButton).toBeFocused();
    await expectFocusUsable(page);

    // When
    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible();
    await tabTo(page, dialog.getByRole('button', { name: 'Remove member' }));
    await page.keyboard.press('Enter');

    // Then
    await expect(memberRow).toHaveCount(0);
    await expect(main.getByRole('heading', { level: 1, name: 'Members' })).toBeFocused();
    await expectFocusUsable(page);
  });

  test('an invited host joins with Tab and Enter', async ({
    page,
    request,
    baseURL,
    newClientContext,
  }) => {
    // Given
    await createSignedInHost(page, request);
    const api = apiActorOf(page, baseURL);
    const workspace = await createWorkspace(api);
    const inviteePage = await (await newClientContext()).newPage();
    const invitee = await createSignedInHost(inviteePage, request);
    await inviteByApi(api, workspace.id, invitee.email, 'viewer');
    const link = await waitForMailLink(request, invitee.email, 'workspace-invitation');
    await inviteePage.goto(link);
    const join = inviteePage.getByRole('main').getByRole('button', { name: 'Join workspace' });

    // When
    await tabTo(inviteePage, join);
    await inviteePage.keyboard.press('Enter');

    // Then
    await expect(inviteePage).toHaveURL(new URL(`/w/${workspace.id}`, baseURL).toString());
    await expectRoleInSwitcher(inviteePage, workspace.name, 'Viewer');
  });
});
