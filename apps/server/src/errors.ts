import {
  UnknownSlideTypeError,
  type ApiError,
  type ApiErrorCode,
  type ApiErrorDetail,
  type PasswordRejectionReason,
  type PresentationNotReadyMeta,
} from '@synapse/shared';
import { HTTPException } from 'hono/http-exception';
import type { z } from 'zod';
import type { PasswordField } from './auth/password-hook.js';

export type ErrorStatus = 400 | 401 | 403 | 404 | 409 | 413 | 415 | 428 | 429 | 500;

export abstract class AppError extends Error {
  abstract readonly status: ErrorStatus;
  abstract readonly code: ApiErrorCode;
  readonly details?: ApiErrorDetail[];

  constructor(publicMessage: string) {
    super(publicMessage);
    this.name = new.target.name;
  }
}

export class ValidationError extends AppError {
  readonly status = 400;
  readonly code = 'validation_failed';
  override readonly details: ApiErrorDetail[];

  constructor(details: ApiErrorDetail[]) {
    super('Request is invalid.');
    this.details = details;
  }
}

/** Maps Zod issues to API details without echoing client input (an unknown key's name). */
export function toDetails(error: z.ZodError): ApiErrorDetail[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    message: issue.code === 'unrecognized_keys' ? 'Unrecognized field.' : issue.message,
  }));
}

export const PASSWORD_REJECTED_MESSAGE = 'Password is not allowed.';

/** A refused new password: one detail with the field and the reason code, never the password. */
export class PasswordRejectedError extends AppError {
  readonly status = 400;
  readonly code = 'password_rejected';
  override readonly details: [{ path: PasswordField; message: PasswordRejectionReason }];

  constructor(reason: PasswordRejectionReason, field: PasswordField = 'password') {
    super(PASSWORD_REJECTED_MESSAGE);
    this.details = [{ path: field, message: reason }];
  }
}

export class UnauthenticatedError extends AppError {
  readonly status = 401;
  readonly code = 'unauthenticated';

  constructor() {
    super('Authentication required.');
  }
}

export class ForbiddenError extends AppError {
  readonly status = 403;
  readonly code = 'forbidden';

  constructor() {
    super('Forbidden.');
  }
}

export class OriginRejectedError extends AppError {
  readonly status = 403;
  readonly code = 'origin_rejected';

  constructor() {
    super('Origin not allowed.');
  }
}

export class NotFoundError extends AppError {
  readonly status = 404;
  readonly code = 'not_found';

  constructor() {
    super('Not found.');
  }
}

/** The workspace does not exist or the caller is no member: one answer, so ids cannot be probed. */
export class WorkspaceNotFoundError extends AppError {
  readonly status = 404;
  readonly code = 'workspace_not_found';

  constructor() {
    super('Workspace not found.');
  }
}

export class MemberNotFoundError extends AppError {
  readonly status = 404;
  readonly code = 'member_not_found';

  constructor() {
    super('Member not found.');
  }
}

export class ConfirmationMismatchError extends AppError {
  readonly status = 400;
  readonly code = 'confirmation_mismatch';

  constructor() {
    super('The confirmation does not match.');
  }
}

export class CannotModifyOwnerError extends AppError {
  readonly status = 403;
  readonly code = 'cannot_modify_owner';

  constructor() {
    super('The owner cannot be changed or removed.');
  }
}

export class OwnerCannotLeaveError extends AppError {
  readonly status = 409;
  readonly code = 'owner_cannot_leave';

  constructor() {
    super('The owner cannot leave; transfer ownership first.');
  }
}

/** The account owns an organization workspace with other members; the message names nothing. */
export class OwnsSharedWorkspacesError extends AppError {
  readonly status = 409;
  readonly code = 'owns_shared_workspaces';

  constructor() {
    super('Transfer ownership or delete your shared workspaces first.');
  }
}

export class CannotModifySelfError extends AppError {
  readonly status = 409;
  readonly code = 'cannot_modify_self';

  constructor() {
    super('You cannot change or remove yourself here.');
  }
}

/** One answer for every unknown, expired, replaced, revoked, used or malformed invitation. */
export class InvitationNotFoundError extends AppError {
  readonly status = 404;
  readonly code = 'invitation_not_found';

  constructor() {
    super('Invitation not found.');
  }
}

export class InvitationEmailMismatchError extends AppError {
  readonly status = 403;
  readonly code = 'invitation_email_mismatch';

  constructor() {
    super('This invitation was sent to a different email address.');
  }
}

export class EmailNotVerifiedError extends AppError {
  readonly status = 403;
  readonly code = 'email_not_verified';

  constructor() {
    super('Email address not verified.');
  }
}

export class AlreadyMemberError extends AppError {
  readonly status = 409;
  readonly code = 'already_member';

  constructor() {
    super('This person is already a member.');
  }
}

export class TooManyInvitationsError extends AppError {
  readonly status = 409;
  readonly code = 'too_many_invitations';

  constructor() {
    super('Too many pending invitations.');
  }
}

/** The presentation does not exist in this workspace (unknown, malformed or another workspace's id). */
export class PresentationNotFoundError extends AppError {
  readonly status = 404;
  readonly code = 'presentation_not_found';

  constructor() {
    super('Presentation not found.');
  }
}

export class VersionRequiredError extends AppError {
  readonly status = 428;
  readonly code = 'version_required';

  constructor() {
    super('If-Match header required.');
  }
}

/** The caller's version is stale; the one detail says who changed it last and when. */
export class VersionConflictError extends AppError {
  readonly status = 409;
  readonly code = 'version_conflict';
  override readonly details: ApiErrorDetail[];

  constructor(meta: { currentVersion: number; updatedBy: string | null; updatedAt: string }) {
    super('The presentation was changed by someone else.');
    this.details = [{ path: 'version', message: 'conflict', meta }];
  }
}

export class PresentationLimitReachedError extends AppError {
  readonly status = 409;
  readonly code = 'presentation_limit_reached';

  constructor() {
    super('Presentation limit reached.');
  }
}

/** The slide is not in this presentation (unknown, malformed or another presentation's id). */
export class SlideNotFoundError extends AppError {
  readonly status = 404;
  readonly code = 'slide_not_found';

  constructor() {
    super('Slide not found.');
  }
}

/** The image is unknown or belongs to another workspace; one answer for both. */
export class ImageNotFoundError extends AppError {
  readonly status = 404;
  readonly code = 'image_not_found';

  constructor() {
    super('Image not found.');
  }
}

/** The file is no accepted image (or cannot be decoded in time); the message never says why. */
export class UnsupportedImageError extends AppError {
  readonly status = 415;
  readonly code = 'unsupported_image';

  constructor() {
    super('The image format is not supported.');
  }
}

export class StorageQuotaExceededError extends AppError {
  readonly status = 409;
  readonly code = 'storage_quota_exceeded';

  constructor() {
    super('The workspace image storage is full.');
  }
}

/**
 * A prepared image copy no longer matches the database (a planned reuse row vanished). A server
 * error without an API code: it maps to `500 internal_error` if it ever escapes.
 */
export class PreparedCopyStaleError extends Error {
  constructor() {
    super('The prepared image copy is stale.');
    this.name = 'PreparedCopyStaleError';
  }
}

/** The add route's answer for a type the registry does not know; the message never names it. */
export class UnknownSlideTypeRequestError extends AppError {
  readonly status = 400;
  readonly code = 'unknown_slide_type';

  constructor() {
    super('Unknown slide type.');
  }
}

export class SlideLimitReachedError extends AppError {
  readonly status = 409;
  readonly code = 'slide_limit_reached';

  constructor() {
    super('Slide limit reached.');
  }
}

export class NotArchivedError extends AppError {
  readonly status = 409;
  readonly code = 'not_archived';

  constructor() {
    super('Archive the presentation before deleting it.');
  }
}

export class PayloadTooLargeError extends AppError {
  readonly status = 413;
  readonly code = 'payload_too_large';

  constructor() {
    super('Payload too large.');
  }
}

/**
 * No such session here, or no usable code or display token: one answer, so none can be probed.
 */
export class SessionNotFoundError extends AppError {
  readonly status = 404;
  readonly code = 'session_not_found';

  constructor() {
    super('Session not found.');
  }
}

export class SessionEndedError extends AppError {
  readonly status = 409;
  readonly code = 'session_ended';

  constructor() {
    super('The session has ended.');
  }
}

export class SessionAlreadyActiveError extends AppError {
  readonly status = 409;
  readonly code = 'session_already_active';
  override readonly details: ApiErrorDetail[];

  constructor(sessionId: string) {
    super('The presentation already has an active session.');
    this.details = [{ path: 'session', message: 'already_active', meta: { sessionId } }];
  }
}

export class PresentationEmptyError extends AppError {
  readonly status = 409;
  readonly code = 'presentation_empty';

  constructor() {
    super('The presentation has no slides.');
  }
}

/** One detail per slide that is not ready, in slide order. */
export class PresentationNotReadyError extends AppError {
  readonly status = 409;
  readonly code = 'presentation_not_ready';
  override readonly details: ApiErrorDetail[];

  constructor(slides: PresentationNotReadyMeta[]) {
    super('The presentation has slides that are not ready.');
    this.details = slides.map(({ slideId, position }) => ({
      path: 'slides',
      message: 'not_ready',
      meta: { slideId, position },
    }));
  }
}

export class SessionFullError extends AppError {
  readonly status = 409;
  readonly code = 'session_full';

  constructor() {
    super('The session is full.');
  }
}

export class JoiningLockedError extends AppError {
  readonly status = 409;
  readonly code = 'joining_locked';

  constructor() {
    super('Joining is locked.');
  }
}

export class NicknameTakenError extends AppError {
  readonly status = 409;
  readonly code = 'nickname_taken';

  constructor() {
    super('This nickname is already taken.');
  }
}

export class ParticipantRemovedError extends AppError {
  readonly status = 403;
  readonly code = 'participant_removed';

  constructor() {
    super('You were removed from this session.');
  }
}

/** One answer for a missing code, a wrong code and an unusable invitation. */
export class SignUpCodeInvalidError extends AppError {
  readonly status = 403;
  readonly code = 'sign_up_code_invalid';

  constructor() {
    super('Sign-up code is missing or invalid.');
  }
}

/** A limit was reached; `retryAfterSeconds` goes into the `Retry-After` header. */
export class RateLimitedError extends AppError {
  readonly status = 429;
  readonly code = 'rate_limited';
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super('Too many requests.');
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface MappedError {
  status: ErrorStatus;
  body: ApiError;
  /** Seconds for the `Retry-After` header, set for a rate-limited answer only. */
  retryAfterSeconds?: number;
  /** True when the error was unexpected and must be logged. */
  unexpected: boolean;
}

const INTERNAL_ERROR_MESSAGE = 'An unexpected error occurred.';

function bodyFor(error: AppError): ApiError {
  const body: ApiError = { error: { code: error.code, message: error.message } };
  if (
    error instanceof ValidationError ||
    error instanceof PasswordRejectedError ||
    error instanceof VersionConflictError ||
    error instanceof SessionAlreadyActiveError ||
    error instanceof PresentationNotReadyError
  ) {
    body.error.details = error.details;
  }
  return body;
}

function fromHttpStatus(status: number): AppError | undefined {
  switch (status) {
    case 400:
      return new ValidationError([]);
    case 401:
      return new UnauthenticatedError();
    case 403:
      return new ForbiddenError();
    case 404:
      return new NotFoundError();
    case 413:
      return new PayloadTooLargeError();
    default:
      return undefined;
  }
}

/** Maps any thrown value to the public error response. Never exposes the cause. */
export function mapError(error: unknown): MappedError {
  let appError: AppError | undefined;
  if (error instanceof AppError) appError = error;
  else if (error instanceof HTTPException) appError = fromHttpStatus(error.status);

  if (appError) {
    return {
      status: appError.status,
      body: bodyFor(appError),
      unexpected: false,
      ...(appError instanceof RateLimitedError
        ? { retryAfterSeconds: appError.retryAfterSeconds }
        : {}),
    };
  }

  return {
    status: 500,
    body: { error: { code: 'internal_error', message: INTERNAL_ERROR_MESSAGE } },
    unexpected: true,
  };
}

/**
 * Describes an unexpected thrown value for the log without including a non-Error value itself.
 * Hono 5 wraps a thrown non-Error in `new Error(<the string, if it is one>, { cause: <value> })`
 * before it reaches `onError`; that wrapper's message would carry the value, so it is described by
 * the type of its cause instead.
 */
export function describeUnexpected(error: unknown): Record<string, unknown> {
  // Its message names the stored slide type, which must stay out of the log.
  if (error instanceof UnknownSlideTypeError) return { name: error.name };
  // A JSON parse error quotes what it could not read, which may be a stored value.
  if (error instanceof SyntaxError) return { name: error.name };
  if (error instanceof Error && error.cause !== undefined && !(error.cause instanceof Error)) {
    return { name: 'NonError', type: typeof error.cause };
  }
  if (error instanceof Error) {
    return { name: error.name, message: error.message, stack: error.stack };
  }
  return { name: 'NonError', type: typeof error };
}
