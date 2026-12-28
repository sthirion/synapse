import type { Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { expect, test } from './helpers/fixtures';
import { blockingAxeRules } from './support/accessibility';
import { DESKTOP, hasHorizontalOverflow, PHONE } from './support/layout';
import { THEME_STATES, applyThemeState } from './support/theme';
import {
  installWorld,
  LONG_WORKSPACE_NAME,
  longDisplayName,
  longEmail,
  mockDeletionCheck,
  mockInvitation,
  mockMember,
  mockPerson,
  mockPreview,
  mockWorkspace,
  type MockPerson,
  type MockWorld,
} from './support/workspace-mocks';
import { neverIssuedToken } from './support/workspaces';

/** One row of the page-state matrix S-1 to S-10 of story 25. */
interface PageState {
  readonly id: string;
  readonly name: string;
  /** Values that must show in full in the page text. */
  readonly longValues: readonly string[];
  readonly dialogOpen: boolean;
  /** Selectors an open popover covers, left out of the axe check (see `blockingAxeRules`). */
  readonly coveredByPopover?: readonly string[];
  /** Mocks the API and reaches the state; returns the list of requests no mock answered. */
  readonly open: (page: Page) => Promise<string[]>;
}

const ADA: Omit<MockPerson, 'id'> = { displayName: 'Ada', email: 'ada@example.com' };
const MARKER_ADMIN = 'A';
const MARKER_EDITOR = 'B';
const MARKER_OWNER = 'O';
const MARKER_ME = 'M';

function ada(): MockPerson {
  return { id: randomUUID(), ...ADA };
}

function personValues(...people: MockPerson[]): string[] {
  return people.flatMap((person) => [person.displayName, person.email]);
}

async function show(page: Page, world: MockWorld, path: string): Promise<string[]> {
  const unmocked = await installWorld(page, world);
  await page.goto(path);
  return unmocked;
}

/**
 * The library of a workspace without presentations, with the long workspace name in full: above the
 * page, or in the side menu where there is one.
 */
async function expectLibraryOf(page: Page): Promise<void> {
  const sideMenu = page.locator('.app-header--side');
  const name = page.getByRole('main').or(sideMenu).getByText(LONG_WORKSPACE_NAME);
  await expect(name.filter({ visible: true })).toHaveCount(1);
  expect(
    await name
      .filter({ visible: true })
      .evaluate(
        (element) => element.scrollWidth <= element.clientWidth || element.clientWidth === 0,
      ),
  ).toBe(true);
  await expect(page.getByText('There are no presentations here yet.')).toBeVisible();
}

function headerState(open: boolean): PageState {
  return {
    id: 'S-1',
    name: open ? 'header with the switcher open' : 'header with the switcher closed',
    longValues: [LONG_WORKSPACE_NAME],
    dialogOpen: false,
    coveredByPopover: open ? ['.workspace-nav'] : [],
    open: async (page) => {
      const me = ada();
      const personal = mockWorkspace({
        name: 'Personal',
        kind: 'personal',
        role: 'owner',
        owner: me,
        memberCount: 1,
      });
      const org = mockWorkspace({ name: LONG_WORKSPACE_NAME, role: 'owner', owner: me });
      const unmocked = await show(page, { user: me, workspaces: [personal, org] }, `/w/${org.id}`);
      await expectLibraryOf(page);
      if (open) {
        await page
          .getByRole('banner')
          .getByRole('button', { name: LONG_WORKSPACE_NAME, exact: true })
          .click();
        await expect(
          page.getByRole('banner').getByRole('listitem').filter({ hasText: LONG_WORKSPACE_NAME }),
        ).toBeVisible();
      }
      return unmocked;
    },
  };
}

const WORKSPACE_HOME: PageState = {
  id: 'S-2',
  name: 'workspace home',
  longValues: [LONG_WORKSPACE_NAME],
  dialogOpen: false,
  open: async (page) => {
    const me = ada();
    const org = mockWorkspace({ name: LONG_WORKSPACE_NAME, role: 'owner', owner: me });
    const unmocked = await show(page, { user: me, workspaces: [org] }, `/w/${org.id}`);
    await expectLibraryOf(page);
    return unmocked;
  },
};

function createWorkspaceState(withError: boolean): PageState {
  return {
    id: 'S-3',
    name: withError ? 'create workspace with a field error' : 'create workspace empty',
    longValues: [],
    dialogOpen: false,
    open: async (page) => {
      const unmocked = await show(page, { user: ada() }, '/workspaces/new');
      await expect(
        page.getByRole('heading', { level: 1, name: 'Create a workspace' }),
      ).toBeVisible();
      if (withError) {
        await page.getByRole('button', { name: 'Create workspace' }).click();
        await expect(
          page.getByRole('alert').filter({ hasText: 'Enter a workspace name.' }),
        ).toBeVisible();
      }
      return unmocked;
    },
  };
}

type SettingsView = 'page' | 'transfer' | 'delete';

function ownerSettingsState(view: SettingsView): PageState {
  const names: Record<SettingsView, string> = {
    page: 'settings as owner',
    transfer: 'settings as owner with the transfer dialog open',
    delete: 'settings as owner with the delete dialog open',
  };
  const admin = mockPerson(MARKER_ADMIN);
  const editor = mockPerson(MARKER_EDITOR);
  return {
    id: 'S-4',
    name: names[view],
    longValues: [LONG_WORKSPACE_NAME, ...personValues(admin, editor)],
    dialogOpen: view !== 'page',
    open: async (page) => {
      const me = ada();
      const org = mockWorkspace({ name: LONG_WORKSPACE_NAME, role: 'owner', owner: me });
      const members = [
        mockMember(me, 'owner'),
        mockMember(admin, 'admin'),
        mockMember(editor, 'editor'),
      ];
      const unmocked = await show(
        page,
        { user: me, workspaces: [org], members },
        `/w/${org.id}/settings`,
      );
      await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
      await expect(page.getByLabel('Workspace name', { exact: true })).toHaveValue(
        LONG_WORKSPACE_NAME,
      );
      await expect(page.getByRole('option')).toHaveCount(3);
      if (view === 'transfer') {
        await page
          .getByLabel('New owner')
          .selectOption({ label: `${admin.displayName} (${admin.email})` });
        await page.getByRole('button', { name: 'Transfer ownership' }).click();
        await expect(
          page.getByRole('dialog', { name: `Transfer ownership to ${admin.displayName}?` }),
        ).toBeVisible();
      } else if (view === 'delete') {
        await page.getByRole('button', { name: 'Delete workspace' }).click();
        await expect(page.getByRole('dialog', { name: 'Delete this workspace?' })).toBeVisible();
      }
      return unmocked;
    },
  };
}

const owner = mockPerson(MARKER_OWNER);
const SETTINGS_READ_ONLY: PageState = {
  id: 'S-5',
  name: 'settings read-only as viewer',
  longValues: [LONG_WORKSPACE_NAME, owner.displayName],
  dialogOpen: false,
  open: async (page) => {
    const me = ada();
    const org = mockWorkspace({ name: LONG_WORKSPACE_NAME, role: 'viewer', owner });
    const unmocked = await show(page, { user: me, workspaces: [org] }, `/w/${org.id}/settings`);
    await expect(page.getByText('Only the owner can change these settings.')).toBeVisible();
    return unmocked;
  },
};

const WORKSPACE_NOT_FOUND: PageState = {
  id: 'S-6',
  name: 'workspace not found',
  longValues: [],
  dialogOpen: false,
  open: async (page) => {
    const unmocked = await show(page, { user: ada() }, `/w/${randomUUID()}`);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Workspace not found' }),
    ).toBeVisible();
    return unmocked;
  },
};

type OwnerMembersView = 'page' | 'remove' | 'revoke';

function ownerMembersState(view: OwnerMembersView): PageState {
  const names: Record<OwnerMembersView, string> = {
    page: 'members as owner',
    remove: 'members as owner with the remove dialog open',
    revoke: 'members as owner with the revoke dialog open',
  };
  const me = mockPerson(MARKER_ME);
  const admin = mockPerson(MARKER_ADMIN);
  const editor = mockPerson(MARKER_EDITOR);
  const firstInvitation = mockInvitation(longEmail('x'), admin);
  const secondInvitation = mockInvitation(longEmail('y'), editor);
  return {
    id: 'S-7',
    name: names[view],
    longValues: [
      LONG_WORKSPACE_NAME,
      ...personValues(me, admin, editor),
      firstInvitation.email,
      secondInvitation.email,
    ],
    dialogOpen: view !== 'page',
    open: async (page) => {
      const org = mockWorkspace({ name: LONG_WORKSPACE_NAME, role: 'owner', owner: me });
      const world: MockWorld = {
        user: me,
        workspaces: [org],
        members: [
          mockMember(me, 'owner'),
          mockMember(admin, 'admin'),
          mockMember(editor, 'editor'),
        ],
        invitations: [firstInvitation, secondInvitation],
      };
      const unmocked = await show(page, world, `/w/${org.id}/members`);
      await expect(
        page.getByRole('heading', { level: 2, name: 'Pending invitations' }),
      ).toBeVisible();
      await expect(page.getByText(firstInvitation.email, { exact: true })).toBeVisible();
      await expect(
        page.getByText('As the owner you cannot leave this workspace.', { exact: false }),
      ).toBeVisible();
      if (view === 'remove') {
        await page.getByRole('button', { name: `Remove ${admin.displayName}` }).click();
        await expect(
          page.getByRole('dialog', { name: `Remove ${admin.displayName}?` }),
        ).toBeVisible();
      } else if (view === 'revoke') {
        await page
          .getByRole('button', { name: `Revoke the invitation to ${firstInvitation.email}` })
          .click();
        await expect(
          page.getByRole('dialog', { name: `Revoke the invitation to ${firstInvitation.email}?` }),
        ).toBeVisible();
      }
      return unmocked;
    },
  };
}

function memberMembersState(role: 'admin' | 'viewer'): PageState {
  const me = mockPerson(MARKER_ME);
  const workspaceOwner = mockPerson(MARKER_OWNER);
  const editor = mockPerson(MARKER_EDITOR);
  return {
    id: 'S-8',
    name: role === 'admin' ? 'members as admin with the leave dialog open' : 'members as viewer',
    longValues: [LONG_WORKSPACE_NAME, ...personValues(me, workspaceOwner, editor)],
    dialogOpen: role === 'admin',
    open: async (page) => {
      const org = mockWorkspace({ name: LONG_WORKSPACE_NAME, role, owner: workspaceOwner });
      const world: MockWorld = {
        user: me,
        workspaces: [org],
        members: [
          mockMember(workspaceOwner, 'owner'),
          mockMember(me, role),
          mockMember(editor, 'editor'),
        ],
      };
      const unmocked = await show(page, world, `/w/${org.id}/members`);
      await expect(page.getByRole('heading', { level: 1, name: 'Members' })).toBeVisible();
      await expect(
        page.getByRole('listitem').filter({ hasText: editor.displayName }),
      ).toBeVisible();
      if (role === 'admin') {
        await expect(
          page.getByRole('heading', { level: 2, name: 'Pending invitations' }),
        ).toBeVisible();
        await page.getByRole('button', { name: 'Leave workspace' }).click();
        await expect(
          page.getByRole('dialog', { name: `Leave ${LONG_WORKSPACE_NAME}?` }),
        ).toBeVisible();
      }
      return unmocked;
    },
  };
}

type InvitePageView = 'signed-out' | 'matching' | 'other' | 'declined' | 'invalid';

function invitePageState(view: InvitePageView): PageState {
  const names: Record<InvitePageView, string> = {
    'signed-out': 'invitation page signed out',
    matching: 'invitation page with the matching email',
    other: 'invitation page with another email',
    declined: 'invitation page after a decline',
    invalid: 'invitation page with an invalid link',
  };
  const inviterName = longDisplayName('I');
  const invitedEmail = longEmail('e');
  const otherEmail = longEmail('f');
  const values: Record<InvitePageView, string[]> = {
    'signed-out': [LONG_WORKSPACE_NAME, inviterName, invitedEmail],
    matching: [LONG_WORKSPACE_NAME, inviterName, invitedEmail],
    other: [inviterName, invitedEmail, otherEmail],
    declined: [LONG_WORKSPACE_NAME],
    invalid: [],
  };
  return {
    id: 'S-9',
    name: names[view],
    longValues: values[view],
    dialogOpen: false,
    open: async (page) => {
      const token = neverIssuedToken();
      const body = view === 'invalid' ? null : mockPreview({ inviterName, email: invitedEmail });
      const user: MockPerson | null =
        view === 'signed-out' || view === 'invalid'
          ? null
          : {
              id: randomUUID(),
              displayName: 'Ada',
              email: view === 'other' ? otherEmail : invitedEmail,
            };
      const unmocked = await show(page, { user, preview: { token, body } }, `/invite/${token}`);
      if (view === 'invalid') {
        await expect(
          page.getByRole('heading', { level: 1, name: 'This invitation link is not valid' }),
        ).toBeVisible();
      } else if (view === 'signed-out') {
        await expect(
          page.getByRole('main').getByRole('link', { name: 'Create account' }),
        ).toBeVisible();
      } else if (view === 'matching') {
        await expect(page.getByRole('button', { name: 'Join workspace' })).toBeVisible();
      } else if (view === 'other') {
        await expect(
          page.getByRole('main').getByRole('button', { name: 'Sign out' }),
        ).toBeVisible();
      } else {
        await page.getByRole('button', { name: 'Decline', exact: true }).click();
        await page
          .getByRole('dialog', { name: `Decline the invitation to ${LONG_WORKSPACE_NAME}?` })
          .getByRole('button', { name: 'Decline invitation' })
          .click();
        await expect(
          page.getByRole('status').filter({
            hasText: `You declined the invitation to ${LONG_WORKSPACE_NAME}.`,
          }),
        ).toBeVisible();
      }
      return unmocked;
    },
  };
}

const SECOND_LONG_NAME = 'V'.repeat(80);
const THIRD_LONG_NAME = 'U'.repeat(80);
const ACCOUNT_DELETE_DIALOG: PageState = {
  id: 'S-10',
  name: 'account delete dialog with blocking workspaces',
  longValues: [LONG_WORKSPACE_NAME, SECOND_LONG_NAME, THIRD_LONG_NAME],
  dialogOpen: true,
  open: async (page) => {
    const deletionCheck = mockDeletionCheck({
      blocking: [
        { id: randomUUID(), name: LONG_WORKSPACE_NAME, memberCount: 3 },
        { id: randomUUID(), name: SECOND_LONG_NAME, memberCount: 12 },
      ],
      deletedWithAccount: [{ id: randomUUID(), name: THIRD_LONG_NAME }],
    });
    const unmocked = await show(page, { user: ada(), deletionCheck }, '/account');
    await page.getByRole('button', { name: 'Delete account' }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete your account?' });
    await expect(
      dialog.getByRole('heading', { name: 'These workspaces block the deletion' }),
    ).toBeVisible();
    await expect(
      dialog.getByRole('heading', { name: 'These workspaces will be deleted with your account' }),
    ).toBeVisible();
    return unmocked;
  },
};

/** 2 + 1 + 2 + 3 + 1 + 1 + 3 + 2 + 5 + 1 = 21 states. */
const STATES: readonly PageState[] = [
  headerState(false),
  headerState(true),
  WORKSPACE_HOME,
  createWorkspaceState(false),
  createWorkspaceState(true),
  ownerSettingsState('page'),
  ownerSettingsState('transfer'),
  ownerSettingsState('delete'),
  SETTINGS_READ_ONLY,
  WORKSPACE_NOT_FOUND,
  ownerMembersState('page'),
  ownerMembersState('remove'),
  ownerMembersState('revoke'),
  memberMembersState('admin'),
  memberMembersState('viewer'),
  invitePageState('signed-out'),
  invitePageState('matching'),
  invitePageState('other'),
  invitePageState('declined'),
  invitePageState('invalid'),
  ACCOUNT_DELETE_DIALOG,
];

const LIGHT_AND_DARK = THEME_STATES.slice(0, 2);
const VIEWPORTS = [
  ['320 px', PHONE],
  ['1280 px', DESKTOP],
] as const;

test.describe('Workspace page states @TEST', () => {
  test('the matrix has 21 states', () => {
    // Given
    const expected = 2 + 1 + 2 + 3 + 1 + 1 + 3 + 2 + 5 + 1;

    // Then
    expect(STATES).toHaveLength(expected);
  });
});

for (const [label, viewport] of VIEWPORTS) {
  for (const state of STATES) {
    test.describe(`${state.id} ${state.name} at ${label} @TEST`, () => {
      test.use({ viewport });

      test('has no horizontal overflow, shows its long values in full and keeps dialogs inside the viewport', async ({
        page,
      }) => {
        // Given
        const unmocked = await state.open(page);

        // Then
        expect(await hasHorizontalOverflow(page)).toBe(false);
        for (const value of state.longValues) {
          await expect(page.locator('body')).toContainText(value);
        }
        if (state.dialogOpen) {
          const box = await page.getByRole('dialog').boundingBox();
          if (!box) throw new Error('The open dialog has no bounding box');
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
          expect(box.y).toBeGreaterThanOrEqual(0);
          expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
        }
        expect(unmocked).toEqual([]);
      });

      for (const theme of LIGHT_AND_DARK) {
        test(`has no serious or critical axe violation in ${theme.name}`, async ({ page }) => {
          // Given
          await applyThemeState(page, theme);
          const unmocked = await state.open(page);

          // When
          const rules = await blockingAxeRules(page, state.coveredByPopover);

          // Then
          expect(rules).toEqual([]);
          expect(unmocked).toEqual([]);
        });
      }
    });
  }
}
