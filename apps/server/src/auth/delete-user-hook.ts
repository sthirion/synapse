import type { DeletionCheckResponse } from '@synapse/shared';
import { APIError } from 'better-auth/api';
import { OwnsSharedWorkspacesError } from '../errors.js';
import type { Logger } from '../logger.js';
import { isSafeRequestId, REQUEST_ID_HEADER } from '../request-id.js';

/** The library code of the refusal; `rewriteLibraryError` maps it to `owns_shared_workspaces`. */
export const OWNS_SHARED_WORKSPACES_LIBRARY_CODE = 'OWNS_SHARED_WORKSPACES';

export interface DeletionCheckSource {
  deletionCheck(userId: string): DeletionCheckResponse;
}

/**
 * The `user.deleteUser.beforeDelete` hook: refuses exactly when the deletion check lists a blocking
 * workspace, the rule the check route answers with. Writes nothing; logs ids and a count only.
 */
export function createBeforeDeleteHook(
  logger: Logger,
  source: DeletionCheckSource,
): (user: { id: string }, request?: Request) => Promise<void> {
  return (user, request) => {
    const { blocking } = source.deletionCheck(user.id);
    if (blocking.length === 0) return Promise.resolve();
    const requestId = request?.headers.get(REQUEST_ID_HEADER);
    logger.info('account_deletion_blocked', {
      ...(isSafeRequestId(requestId) ? { requestId } : {}),
      userId: user.id,
      blockingCount: blocking.length,
    });
    return Promise.reject(
      new APIError('CONFLICT', {
        message: new OwnsSharedWorkspacesError().message,
        code: OWNS_SHARED_WORKSPACES_LIBRARY_CODE,
      }),
    );
  };
}
