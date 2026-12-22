import { describe, expect, it } from 'vitest';
import {
  assignableRoles,
  can,
  workspaceActions,
  workspaceKinds,
  workspaceRoles,
  type WorkspaceAction,
  type WorkspaceKind,
  type WorkspaceRole,
} from './permissions.js';

const O = 'owner';
const A = 'admin';
const E = 'editor';
const V = 'viewer';

/** Written out by hand from the approved table; roles that are allowed, per action (organization). */
const ORGANIZATION_ALLOWED: Record<WorkspaceAction, WorkspaceRole[]> = {
  'workspace.view': [O, A, E, V],
  'members.view': [O, A, E, V],
  'content.edit': [O, A, E],
  'session.run': [O, A, E],
  'members.manage': [O, A],
  'workspace.rename': [O],
  'workspace.transfer': [O],
  'workspace.delete': [O],
  'workspace.leave': [A, E, V],
};

const PERSONAL_ALWAYS_FALSE: WorkspaceAction[] = [
  'members.manage',
  'workspace.rename',
  'workspace.transfer',
  'workspace.delete',
  'workspace.leave',
];

const COMBINATIONS: [WorkspaceRole, WorkspaceAction, WorkspaceKind][] = workspaceRoles.flatMap(
  (role) =>
    workspaceActions.flatMap((action) =>
      workspaceKinds.map((kind): [WorkspaceRole, WorkspaceAction, WorkspaceKind] => [
        role,
        action,
        kind,
      ]),
    ),
);

describe('exports', () => {
  it('lists the roles, assignable roles, kinds and nine actions', () => {
    expect(workspaceRoles).toEqual(['owner', 'admin', 'editor', 'viewer']);
    expect(assignableRoles).toEqual(['admin', 'editor', 'viewer']);
    expect(workspaceKinds).toEqual(['personal', 'organization']);
    expect(workspaceActions).toHaveLength(9);
  });
});

describe('can', () => {
  it('covers all 72 combinations', () => {
    expect(COMBINATIONS).toHaveLength(72);
  });

  it.each(COMBINATIONS)('%s, %s, %s matches the approved table', (role, action, kind) => {
    const personalRefused = kind === 'personal' && PERSONAL_ALWAYS_FALSE.includes(action);
    const expected = !personalRefused && ORGANIZATION_ALLOWED[action].includes(role);

    expect(can(role, action, kind)).toBe(expected);
  });

  it('refuses the owner to leave an organization', () => {
    expect(can('owner', 'workspace.leave', 'organization')).toBe(false);
  });

  it('refuses deleting a personal workspace even to its owner', () => {
    expect(can('owner', 'workspace.delete', 'personal')).toBe(false);
  });

  it('refuses a viewer to edit content', () => {
    expect(can('viewer', 'content.edit', 'organization')).toBe(false);
  });
});
