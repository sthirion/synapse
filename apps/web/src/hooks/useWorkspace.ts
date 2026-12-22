import type { WorkspaceAction, WorkspaceRole, WorkspaceSummary } from '@synapse/shared';
import { createContext, useContext } from 'react';

export interface WorkspaceValue {
  readonly workspace: WorkspaceSummary;
  readonly role: WorkspaceRole;
  /** The shared `can(role, action, workspace.kind)`. */
  readonly can: (action: WorkspaceAction) => boolean;
}

export const WorkspaceContext = createContext<WorkspaceValue | null>(null);

/** The workspace of the surrounding `WorkspaceLayout`; throws outside it. */
export function useWorkspace(): WorkspaceValue {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error('useWorkspace must be used inside WorkspaceLayout');
  return value;
}

export interface WorkspaceAccessValue {
  /** Changes whenever an access change was reported; keys content that must drop open dialogs. */
  readonly epoch: number;
  /** Reports a failed workspace call; only `403 forbidden` and `404 workspace_not_found` count. */
  readonly report: (error: unknown) => void;
}

export const WorkspaceAccessContext = createContext<WorkspaceAccessValue | null>(null);

export function useWorkspaceAccess(): WorkspaceAccessValue {
  const value = useContext(WorkspaceAccessContext);
  if (!value) throw new Error('useWorkspaceAccess must be used inside WorkspaceLayout');
  return value;
}
