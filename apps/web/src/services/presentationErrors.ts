import type { ApiErrorCode } from '@synapse/shared';
import { ApiRequestError } from './api';
import { isUnauthenticated } from './session';
import type { MessageKey } from './validation';
import { isAccessChange } from './workspaces';

export type PresentationAction =
  | 'list'
  | 'loadMore'
  | 'create'
  | 'rename'
  | 'duplicate'
  | 'copy'
  | 'archive'
  | 'restore'
  | 'delete';

export type PresentationErrorMap = Partial<Record<ApiErrorCode, MessageKey>>;

const GENERIC: MessageKey = 'presentationErrors.generic';

type ActionMessages = Partial<Record<PresentationAction, MessageKey>>;

const NOT_FOUND: MessageKey = 'presentationErrors.notFound';

const MESSAGES: Partial<Record<ApiErrorCode, ActionMessages>> = {
  presentation_limit_reached: {
    create: 'presentationErrors.limit',
    duplicate: 'presentationErrors.limit',
    copy: 'presentationErrors.limitTarget',
  },
  storage_quota_exceeded: { copy: 'presentationErrors.quota' },
  rate_limited: {
    duplicate: 'presentationErrors.rateLimited',
    copy: 'presentationErrors.rateLimited',
  },
  presentation_not_found: {
    rename: NOT_FOUND,
    duplicate: NOT_FOUND,
    copy: NOT_FOUND,
    archive: NOT_FOUND,
    restore: NOT_FOUND,
    delete: NOT_FOUND,
  },
  version_conflict: { rename: 'presentationErrors.conflict' },
  not_archived: { delete: 'presentationErrors.notArchived' },
  validation_failed: {
    copy: 'presentationErrors.chooseWorkspace',
    loadMore: 'presentationErrors.listChanged',
  },
};

/** The message for a failed library call; `null` when something else is the feedback. */
export function presentationErrorKey(
  error: unknown,
  action: PresentationAction,
  extra: PresentationErrorMap = {},
): MessageKey | null {
  if (!(error instanceof ApiRequestError)) return GENERIC;
  const override = Object.hasOwn(extra, error.code) ? extra[error.code] : undefined;
  if (override) return override;
  if (isUnauthenticated(error)) return null;
  // As `unknown`: the guard's false branch would otherwise narrow `error` to `never`.
  if (isAccessChange(error as unknown)) {
    return action === 'copy' ? 'presentationErrors.targetLost' : null;
  }
  if (error.code === 'validation_failed' && action === 'rename') {
    return error.details?.some((detail) => detail.path === 'title')
      ? 'presentationErrors.checkTitle'
      : GENERIC;
  }
  return MESSAGES[error.code]?.[action] ?? GENERIC;
}

export function isPresentationGone(error: unknown): boolean {
  return (
    error instanceof ApiRequestError &&
    error.status === 404 &&
    error.code === 'presentation_not_found'
  );
}
