import { describe, expect, it } from 'vitest';
import { ApiError, ApiErrorCode, ApiErrorDetail } from './api-error.js';

describe('ApiErrorCode', () => {
  it('lists the earlier codes unchanged, then the live session and sign-up codes', () => {
    expect(ApiErrorCode.options).toEqual([
      'validation_failed',
      'unauthenticated',
      'forbidden',
      'origin_rejected',
      'not_found',
      'payload_too_large',
      'internal_error',
      'invalid_credentials',
      'email_not_verified',
      'password_rejected',
      'invalid_current_password',
      'invalid_token',
      'rate_limited',
      'workspace_not_found',
      'member_not_found',
      'confirmation_mismatch',
      'cannot_modify_owner',
      'owner_cannot_leave',
      'cannot_modify_self',
      'invitation_not_found',
      'invitation_email_mismatch',
      'already_member',
      'too_many_invitations',
      'owns_shared_workspaces',
      'presentation_not_found',
      'slide_not_found',
      'image_not_found',
      'version_required',
      'version_conflict',
      'unknown_slide_type',
      'slide_limit_reached',
      'presentation_limit_reached',
      'not_archived',
      'unsupported_image',
      'storage_quota_exceeded',
      'session_not_found',
      'session_ended',
      'session_full',
      'joining_locked',
      'nickname_taken',
      'participant_removed',
      'presentation_not_ready',
      'presentation_empty',
      'session_already_active',
      'sign_up_code_invalid',
    ]);
  });

  it('rejects a near-miss of a workspace code', () => {
    expect(ApiErrorCode.safeParse('workspace_missing').success).toBe(false);
  });

  it.each([
    'invalid_credentials',
    'email_not_verified',
    'password_rejected',
    'invalid_current_password',
    'invalid_token',
    'rate_limited',
    'not_found',
  ])('accepts %s', (code) => {
    expect(ApiErrorCode.safeParse(code).success).toBe(true);
  });

  it('rejects an unknown code', () => {
    expect(ApiErrorCode.safeParse('no_such_code').success).toBe(false);
  });
});

describe('ApiErrorDetail', () => {
  it('accepts a path and a message', () => {
    const detail = { path: 'nickname', message: 'Must be 1 to 24 characters.' };
    expect(ApiErrorDetail.parse(detail)).toEqual(detail);
  });

  it('keeps a meta object', () => {
    const detail = { path: 'version', message: 'conflict', meta: { currentVersion: 2 } };
    expect(ApiErrorDetail.parse(detail)).toEqual(detail);
  });

  it('rejects a meta that is not an object', () => {
    expect(ApiErrorDetail.safeParse({ path: 'a', message: 'b', meta: 'x' }).success).toBe(false);
  });

  it('rejects a detail without a path', () => {
    expect(ApiErrorDetail.safeParse({ message: 'y' }).success).toBe(false);
  });
});

describe('ApiError', () => {
  it('accepts a validation error with details', () => {
    const error = {
      error: {
        code: 'validation_failed',
        message: 'Request is invalid.',
        details: [{ path: 'nickname', message: 'Must be 1 to 24 characters.' }],
      },
    };
    expect(ApiError.parse(error)).toEqual(error);
  });

  it('keeps the meta of a version conflict detail', () => {
    const error = {
      error: {
        code: 'version_conflict',
        message: 'The presentation was changed by someone else.',
        details: [
          {
            path: 'version',
            message: 'conflict',
            meta: { currentVersion: 43, updatedBy: 'Ada', updatedAt: '2026-12-19T10:42:00.000Z' },
          },
        ],
      },
    };
    expect(ApiError.parse(error)).toEqual(error);
  });

  it('accepts an error without details', () => {
    const error = { error: { code: 'not_found', message: 'Not found.' } };
    expect(ApiError.parse(error)).toEqual(error);
  });

  it.each([
    ['an unknown code', { error: { code: 'teapot', message: 'x' } }],
    ['a missing message', { error: { code: 'not_found' } }],
    [
      'a detail without a path',
      { error: { code: 'validation_failed', message: 'x', details: [{ message: 'y' }] } },
    ],
    ['a missing error envelope', { code: 'not_found', message: 'x' }],
  ])('rejects %s', (_name, value) => {
    expect(ApiError.safeParse(value).success).toBe(false);
  });
});
