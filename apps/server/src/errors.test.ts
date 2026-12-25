import { ApiError, UnknownSlideTypeError, passwordRejectedError } from '@synapse/shared';
import { HTTPException } from 'hono/http-exception';
import { describe, expect, it } from 'vitest';
import {
  ImageNotFoundError,
  SlideLimitReachedError,
  SlideNotFoundError,
  UnknownSlideTypeRequestError,
  CannotModifyOwnerError,
  CannotModifySelfError,
  ConfirmationMismatchError,
  ForbiddenError,
  AlreadyMemberError,
  EmailNotVerifiedError,
  InvitationEmailMismatchError,
  InvitationNotFoundError,
  TooManyInvitationsError,
  MemberNotFoundError,
  OwnerCannotLeaveError,
  OwnsSharedWorkspacesError,
  WorkspaceNotFoundError,
  NotArchivedError,
  PresentationLimitReachedError,
  PresentationNotFoundError,
  VersionConflictError,
  VersionRequiredError,
  NotFoundError,
  OriginRejectedError,
  PasswordRejectedError,
  PayloadTooLargeError,
  PreparedCopyStaleError,
  RateLimitedError,
  StorageQuotaExceededError,
  UnauthenticatedError,
  UnsupportedImageError,
  ValidationError,
  JoiningLockedError,
  NicknameTakenError,
  ParticipantRemovedError,
  PresentationEmptyError,
  PresentationNotReadyError,
  SessionAlreadyActiveError,
  SessionEndedError,
  SessionFullError,
  SessionNotFoundError,
  describeUnexpected,
  mapError,
} from './errors.js';

describe('mapError', () => {
  it.each([
    [
      new ValidationError([{ path: 'a', message: 'bad' }]),
      400,
      'validation_failed',
      'Request is invalid.',
    ],
    [new UnauthenticatedError(), 401, 'unauthenticated', 'Authentication required.'],
    [new ForbiddenError(), 403, 'forbidden', 'Forbidden.'],
    [new OriginRejectedError(), 403, 'origin_rejected', 'Origin not allowed.'],
    [new NotFoundError(), 404, 'not_found', 'Not found.'],
    [new PayloadTooLargeError(), 413, 'payload_too_large', 'Payload too large.'],
    [new UnsupportedImageError(), 415, 'unsupported_image', 'The image format is not supported.'],
    [
      new StorageQuotaExceededError(),
      409,
      'storage_quota_exceeded',
      'The workspace image storage is full.',
    ],
    [new WorkspaceNotFoundError(), 404, 'workspace_not_found', 'Workspace not found.'],
    [new MemberNotFoundError(), 404, 'member_not_found', 'Member not found.'],
    [new InvitationNotFoundError(), 404, 'invitation_not_found', 'Invitation not found.'],
    [
      new InvitationEmailMismatchError(),
      403,
      'invitation_email_mismatch',
      'This invitation was sent to a different email address.',
    ],
    [new EmailNotVerifiedError(), 403, 'email_not_verified', 'Email address not verified.'],
    [new AlreadyMemberError(), 409, 'already_member', 'This person is already a member.'],
    [
      new OwnsSharedWorkspacesError(),
      409,
      'owns_shared_workspaces',
      'Transfer ownership or delete your shared workspaces first.',
    ],
    [new TooManyInvitationsError(), 409, 'too_many_invitations', 'Too many pending invitations.'],
    [
      new ConfirmationMismatchError(),
      400,
      'confirmation_mismatch',
      'The confirmation does not match.',
    ],
    [
      new CannotModifyOwnerError(),
      403,
      'cannot_modify_owner',
      'The owner cannot be changed or removed.',
    ],
    [
      new OwnerCannotLeaveError(),
      409,
      'owner_cannot_leave',
      'The owner cannot leave; transfer ownership first.',
    ],
    [
      new CannotModifySelfError(),
      409,
      'cannot_modify_self',
      'You cannot change or remove yourself here.',
    ],
    [new PresentationNotFoundError(), 404, 'presentation_not_found', 'Presentation not found.'],
    [new VersionRequiredError(), 428, 'version_required', 'If-Match header required.'],
    [
      new PresentationLimitReachedError(),
      409,
      'presentation_limit_reached',
      'Presentation limit reached.',
    ],
    [new NotArchivedError(), 409, 'not_archived', 'Archive the presentation before deleting it.'],
  ])('maps %s', (error, status, code, message) => {
    const mapped = mapError(error);
    expect(mapped.status).toBe(status);
    expect(mapped.unexpected).toBe(false);
    expect(mapped.body.error).toMatchObject({ code, message });
    expect(ApiError.safeParse(mapped.body).success).toBe(true);
  });

  it.each([
    new WorkspaceNotFoundError(),
    new MemberNotFoundError(),
    new ConfirmationMismatchError(),
    new CannotModifyOwnerError(),
    new OwnerCannotLeaveError(),
    new CannotModifySelfError(),
    new InvitationNotFoundError(),
    new InvitationEmailMismatchError(),
    new EmailNotVerifiedError(),
    new AlreadyMemberError(),
    new OwnsSharedWorkspacesError(),
    new TooManyInvitationsError(),
  ])('gives %s a body with only code and message', (error) => {
    expect(Object.keys(mapError(error).body.error).sort()).toEqual(['code', 'message']);
  });

  it.each([
    new InvitationNotFoundError(),
    new InvitationEmailMismatchError(),
    new EmailNotVerifiedError(),
    new AlreadyMemberError(),
    new OwnsSharedWorkspacesError(),
    new TooManyInvitationsError(),
  ])('gives %s a message without an address, id or token', (error) => {
    expect(error.message).not.toMatch(/@|[0-9a-f]{8}-[0-9a-f]{4}|[A-Za-z0-9_-]{43}/);
  });

  it('maps a version conflict to 409 with exactly one detail carrying the meta', () => {
    const meta = { currentVersion: 4, updatedBy: 'Ada', updatedAt: '2026-12-23T10:42:00.000Z' };

    const mapped = mapError(new VersionConflictError(meta));

    expect(mapped.status).toBe(409);
    expect(mapped.unexpected).toBe(false);
    expect(mapped.body.error).toEqual({
      code: 'version_conflict',
      message: 'The presentation was changed by someone else.',
      details: [{ path: 'version', message: 'conflict', meta }],
    });
  });

  it.each([
    [new SessionNotFoundError(), 404, 'session_not_found'],
    [new SessionEndedError(), 409, 'session_ended'],
    [new PresentationEmptyError(), 409, 'presentation_empty'],
    [new SessionFullError(), 409, 'session_full'],
    [new JoiningLockedError(), 409, 'joining_locked'],
    [new NicknameTakenError(), 409, 'nickname_taken'],
    [new ParticipantRemovedError(), 403, 'participant_removed'],
  ])('maps %s to its status and code, without details', (error, status, code) => {
    const mapped = mapError(error);

    expect(mapped.status).toBe(status);
    expect(mapped.body.error).toEqual({ code, message: error.message });
    expect(ApiError.safeParse(mapped.body).success).toBe(true);
  });

  it('keeps the session id detail of an already active session', () => {
    const mapped = mapError(new SessionAlreadyActiveError('s1'));

    expect(mapped.status).toBe(409);
    expect(mapped.body.error.details).toEqual([
      { path: 'session', message: 'already_active', meta: { sessionId: 's1' } },
    ]);
  });

  it('keeps one detail per slide that is not ready', () => {
    const mapped = mapError(new PresentationNotReadyError([{ slideId: 'a', position: 2 }]));

    expect(mapped.body.error.details).toEqual([
      { path: 'slides', message: 'not_ready', meta: { slideId: 'a', position: 2 } },
    ]);
  });

  it('maps a rate limit to 429 rate_limited and carries its Retry-After seconds', () => {
    const mapped = mapError(new RateLimitedError(3000));

    expect(mapped.status).toBe(429);
    expect(mapped.body.error).toEqual({ code: 'rate_limited', message: 'Too many requests.' });
    expect(mapped.retryAfterSeconds).toBe(3000);
    expect(mapped.unexpected).toBe(false);
  });

  it('maps a stale prepared copy to 500 internal_error as an unexpected error', () => {
    const mapped = mapError(new PreparedCopyStaleError());

    expect(mapped.status).toBe(500);
    expect(mapped.unexpected).toBe(true);
    expect(mapped.body.error.code).toBe('internal_error');
    expect(JSON.stringify(mapped.body)).not.toContain('stale');
  });

  it('gives no Retry-After seconds for other errors', () => {
    expect(mapError(new NotFoundError())).not.toHaveProperty('retryAfterSeconds');
  });

  it('maps a password rejection to 400 password_rejected with exactly one detail', () => {
    const mapped = mapError(new PasswordRejectedError('common', 'newPassword'));

    expect(mapped.status).toBe(400);
    expect(mapped.unexpected).toBe(false);
    expect(passwordRejectedError.parse(mapped.body)).toEqual({
      error: {
        code: 'password_rejected',
        message: 'Password is not allowed.',
        details: [{ path: 'newPassword', message: 'common' }],
      },
    });
  });

  it('defaults a password rejection to the password field', () => {
    expect(new PasswordRejectedError('too_short').details).toEqual([
      { path: 'password', message: 'too_short' },
    ]);
  });

  it('includes details only for validation errors', () => {
    const details = [{ path: 'a', message: 'bad' }];
    expect(mapError(new ValidationError(details)).body.error.details).toEqual(details);
    expect(mapError(new NotFoundError()).body.error).not.toHaveProperty('details');
  });

  it.each([
    [400, 'validation_failed'],
    [401, 'unauthenticated'],
    [403, 'forbidden'],
    [404, 'not_found'],
    [413, 'payload_too_large'],
  ])('maps an HTTPException %i', (status, code) => {
    const mapped = mapError(new HTTPException(status as 400));
    expect(mapped.status).toBe(status);
    expect(mapped.body.error.code).toBe(code);
    expect(mapped.unexpected).toBe(false);
  });

  it.each([
    [new SlideNotFoundError(), 404, 'slide_not_found', 'Slide not found.'],
    [new ImageNotFoundError(), 404, 'image_not_found', 'Image not found.'],
    [new UnknownSlideTypeRequestError(), 400, 'unknown_slide_type', 'Unknown slide type.'],
    [new SlideLimitReachedError(), 409, 'slide_limit_reached', 'Slide limit reached.'],
  ])('maps %o to its fixed answer', (error, status, code, message) => {
    expect(mapError(error)).toEqual({
      status,
      unexpected: false,
      body: { error: { code, message } },
    });
  });

  it('keeps a stored unknown slide type an unexpected 500 that never names the type', () => {
    const mapped = mapError(new UnknownSlideTypeError('secret-type'));

    expect(mapped.status).toBe(500);
    expect(mapped.unexpected).toBe(true);
    expect(JSON.stringify(mapped.body)).not.toContain('secret-type');
  });

  it('maps an HTTPException with another status to a generic 500', () => {
    const mapped = mapError(new HTTPException(418));
    expect(mapped.status).toBe(500);
    expect(mapped.unexpected).toBe(true);
  });

  it('maps an unexpected Error to a generic 500 without leaking its message', () => {
    const mapped = mapError(new Error('SELECT * FROM secret_table at C:\\app\\x.ts'));
    expect(mapped).toEqual({
      status: 500,
      unexpected: true,
      body: { error: { code: 'internal_error', message: 'An unexpected error occurred.' } },
    });
  });

  it('maps a non-Error value to a generic 500', () => {
    const mapped = mapError('boom');
    expect(mapped.status).toBe(500);
    expect(mapped.unexpected).toBe(true);
    expect(JSON.stringify(mapped.body)).not.toContain('boom');
  });
});

describe('describeUnexpected', () => {
  it('describes an Error with name, message and stack', () => {
    const described = describeUnexpected(new TypeError('x'));
    expect(described).toMatchObject({ name: 'TypeError', message: 'x' });
    expect(typeof described.stack).toBe('string');
  });

  it('describes a non-Error by type only', () => {
    expect(describeUnexpected('boom')).toEqual({ name: 'NonError', type: 'string' });
  });

  it('describes a framework wrapper around a thrown string by the type of its cause', () => {
    // Given Hono 5's wrapper of a thrown string: the message repeats the value
    const wrapper = new Error('secret-value', { cause: 'secret-value' });

    // When
    const described = describeUnexpected(wrapper);

    // Then
    expect(described).toEqual({ name: 'NonError', type: 'string' });
    expect(JSON.stringify(described)).not.toContain('secret-value');
  });

  it('describes a framework wrapper around a thrown object by the type of its cause', () => {
    expect(describeUnexpected(new Error(undefined, { cause: { token: 'x' } }))).toEqual({
      name: 'NonError',
      type: 'object',
    });
  });

  it('describes the shared unknown slide type error by name only, never its type', () => {
    const described = describeUnexpected(new UnknownSlideTypeError('secret-type'));

    expect(described).toEqual({ name: 'UnknownSlideTypeError' });
  });

  it('describes a SyntaxError by its name only, since its message quotes the input', () => {
    const described = describeUnexpected(new SyntaxError('"zq-marker" is not valid JSON'));

    expect(described).toEqual({ name: 'SyntaxError' });
  });

  it('keeps the details of an Error whose cause is an Error', () => {
    const described = describeUnexpected(new Error('outer', { cause: new Error('inner') }));
    expect(described).toMatchObject({ name: 'Error', message: 'outer' });
  });
});
