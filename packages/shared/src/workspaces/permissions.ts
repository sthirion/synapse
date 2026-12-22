export const workspaceRoles = ['owner', 'admin', 'editor', 'viewer'] as const;
export type WorkspaceRole = (typeof workspaceRoles)[number];

/** The roles an invitation or a role change may give: never `owner`. */
export const assignableRoles = ['admin', 'editor', 'viewer'] as const;
export type AssignableRole = (typeof assignableRoles)[number];

export const workspaceKinds = ['personal', 'organization'] as const;
export type WorkspaceKind = (typeof workspaceKinds)[number];

export const workspaceActions = [
  'workspace.view',
  'members.view',
  'content.edit',
  'session.run',
  'members.manage',
  'workspace.rename',
  'workspace.transfer',
  'workspace.delete',
  'workspace.leave',
] as const;
export type WorkspaceAction = (typeof workspaceActions)[number];

const ALL_ROLES: readonly WorkspaceRole[] = ['owner', 'admin', 'editor', 'viewer'];
const CAN_EDIT: readonly WorkspaceRole[] = ['owner', 'admin', 'editor'];
const CAN_MANAGE: readonly WorkspaceRole[] = ['owner', 'admin'];
const OWNER_ONLY: readonly WorkspaceRole[] = ['owner'];
const NOT_OWNER: readonly WorkspaceRole[] = ['admin', 'editor', 'viewer'];

/** The roles that may do each action in an organization workspace. */
const ORGANIZATION_MATRIX: Record<WorkspaceAction, readonly WorkspaceRole[]> = {
  'workspace.view': ALL_ROLES,
  'members.view': ALL_ROLES,
  'content.edit': CAN_EDIT,
  'session.run': CAN_EDIT,
  'members.manage': CAN_MANAGE,
  'workspace.rename': OWNER_ONLY,
  'workspace.transfer': OWNER_ONLY,
  'workspace.delete': OWNER_ONLY,
  'workspace.leave': NOT_OWNER,
};

/** A personal workspace has one member and cannot be managed, renamed, transferred, deleted or left. */
const PERSONAL_REFUSED: ReadonlySet<WorkspaceAction> = new Set([
  'members.manage',
  'workspace.rename',
  'workspace.transfer',
  'workspace.delete',
  'workspace.leave',
]);

export function can(role: WorkspaceRole, action: WorkspaceAction, kind: WorkspaceKind): boolean {
  if (kind === 'personal' && PERSONAL_REFUSED.has(action)) return false;
  return ORGANIZATION_MATRIX[action].includes(role);
}
