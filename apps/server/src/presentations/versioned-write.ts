import {
  PresentationLimitReachedError,
  PresentationNotFoundError,
  VersionConflictError,
} from '../errors.js';
import { MAX_PRESENTATIONS_PER_WORKSPACE } from '@synapse/shared';
import type { PresentationRepository } from './presentation-repository.js';

export interface VersionedWriteInput {
  workspaceId: string;
  presentationId: string;
  expectedVersion: number;
  userId: string;
  at: Date;
  /** The caller's own column changes. */
  title?: string;
  titleSearch?: string;
}

export interface VersionedWriteResult {
  version: number;
  updatedAt: Date;
  updatedBy: string;
}

/** Refuses a create when the workspace already holds the maximum (active and archived alike). */
export function assertPresentationLimit(count: number): void {
  if (count >= MAX_PRESENTATIONS_PER_WORKSPACE) throw new PresentationLimitReachedError();
}

/**
 * Bumps the version only when the caller holds the current one, in one synchronous transaction
 * (no `await` inside). Zero rows changed: `404 presentation_not_found` when the presentation is
 * missing in the workspace, otherwise `409 version_conflict` with the meta read in the same
 * transaction. `inTransaction` runs after the check, so its writes commit or roll back with the
 * bump: an error it throws leaves the version unchanged.
 */
export function versionedWrite(
  repository: PresentationRepository,
  { expectedVersion, ...input }: VersionedWriteInput,
  inTransaction?: (tx: PresentationRepository) => void,
): VersionedWriteResult {
  return repository.transaction((tx) => {
    const changed = tx.bumpVersion({ ...input, expectedVersion });
    if (changed === 0) {
      const current = tx.findConflict(input.workspaceId, input.presentationId);
      if (!current) throw new PresentationNotFoundError();
      throw new VersionConflictError({
        currentVersion: current.currentVersion,
        updatedBy: current.updatedBy,
        updatedAt: current.updatedAt.toISOString(),
      });
    }
    const returned: unknown = inTransaction?.(tx);
    if (returned instanceof Promise) {
      throw new TypeError('versionedWrite callback must be synchronous.');
    }
    return { version: expectedVersion + 1, updatedAt: input.at, updatedBy: input.userId };
  });
}
