import type { ApiErrorCode } from '@synapse/shared';
import { describe, expect, it } from 'vitest';
import { ApiRequestError } from './api';
import { presentationErrorKey, type PresentationAction } from './presentationErrors';

const failure = (status: number, code: ApiErrorCode, path?: string) =>
  new ApiRequestError(status, code, 'x', path ? [{ path, message: 'x' }] : undefined);

describe('presentationErrorKey', () => {
  it.each<[number, ApiErrorCode, PresentationAction, string | null]>([
    [409, 'presentation_limit_reached', 'create', 'limit'],
    [409, 'presentation_limit_reached', 'duplicate', 'limit'],
    [409, 'presentation_limit_reached', 'copy', 'limitTarget'],
    [409, 'storage_quota_exceeded', 'copy', 'quota'],
    [429, 'rate_limited', 'duplicate', 'rateLimited'],
    [429, 'rate_limited', 'copy', 'rateLimited'],
    [429, 'rate_limited', 'archive', 'generic'],
    [404, 'presentation_not_found', 'rename', 'notFound'],
    [404, 'presentation_not_found', 'duplicate', 'notFound'],
    [404, 'presentation_not_found', 'copy', 'notFound'],
    [404, 'presentation_not_found', 'archive', 'notFound'],
    [404, 'presentation_not_found', 'restore', 'notFound'],
    [404, 'presentation_not_found', 'delete', 'notFound'],
    [409, 'version_conflict', 'rename', 'conflict'],
    [409, 'not_archived', 'delete', 'notArchived'],
    [400, 'validation_failed', 'copy', 'chooseWorkspace'],
    [400, 'validation_failed', 'loadMore', 'listChanged'],
    [400, 'validation_failed', 'list', 'generic'],
    [404, 'workspace_not_found', 'copy', 'targetLost'],
    [403, 'forbidden', 'copy', 'targetLost'],
    [404, 'workspace_not_found', 'list', null],
    [403, 'forbidden', 'delete', null],
    [401, 'unauthenticated', 'copy', null],
    [403, 'origin_rejected', 'rename', 'generic'],
    [428, 'version_required', 'rename', 'generic'],
    [500, 'internal_error', 'create', 'generic'],
  ])('maps %i %s on %s', (status, code, action, key) => {
    expect(presentationErrorKey(failure(status, code), action)).toBe(
      key === null ? null : `presentationErrors.${key}`,
    );
  });

  it.each([
    ['title', 'presentationErrors.checkTitle'],
    ['If-Match', 'presentationErrors.generic'],
  ])('maps a rename 400 on %s', (path, key) => {
    expect(presentationErrorKey(failure(400, 'validation_failed', path), 'rename')).toBe(key);
  });

  it('gives the generic message for anything that is not an API error', () => {
    expect(presentationErrorKey(new TypeError('network'), 'list')).toBe(
      'presentationErrors.generic',
    );
  });

  it('lets an extra entry win over the built-in one', () => {
    const key = presentationErrorKey(failure(409, 'version_conflict'), 'rename', {
      version_conflict: 'presentationErrors.generic',
    });

    expect(key).toBe('presentationErrors.generic');
  });
});
