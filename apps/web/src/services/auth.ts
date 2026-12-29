import {
  VERIFY_EMAIL_CALLBACK,
  deletionCheckResponse,
  inviteVerifyCallback,
  meResponse,
  signUpOptionsResponse,
  type ApproveEmailChangeRequest,
  type ChangeEmailRequest,
  type ChangePasswordRequest,
  type ConfirmEmailRequest,
  type DeleteAccountRequest,
  type DeletionCheckResponse,
  type MeResponse,
  type RequestPasswordResetRequest,
  type ResendVerificationRequest,
  type ResetPasswordRequest,
  type SignInRequest,
  type SignUpOptionsResponse,
  type SignUpRequest,
  type UpdateDisplayNameRequest,
} from '@synapse/shared';
import { ApiRequestError, apiRequest } from './api';
import { invitationTokenFromPath } from './invitations';
import { safeNextPath } from './navigation';

export const RESET_CALLBACK = '/reset-password';
export const EMAIL_CHANGE_CALLBACK = '/account?email=changed';

/**
 * The verification callback for a sign-up or resend. Only an exact, well-formed invitation path in
 * `next` (after `safeNextPath`) yields the invite callback, built by the shared builder; all else is plain.
 */
export function verifyCallbackFor(next: string | null | undefined): string {
  const token = invitationTokenFromPath(safeNextPath(next));
  return token ? inviteVerifyCallback(token) : VERIFY_EMAIL_CALLBACK;
}

/** The signed-in session, or `null` when the server answers `401` (signed out is not an error). */
export async function fetchCurrentUser(signal?: AbortSignal): Promise<MeResponse | null> {
  try {
    const body = await apiRequest<unknown>('/api/me', signal ? { signal } : {});
    return meResponse.parse(body);
  } catch (error) {
    if (error instanceof ApiRequestError && error.status === 401) return null;
    throw error;
  }
}

/** What the sign-up form has to ask for. */
export async function fetchSignUpOptions(signal?: AbortSignal): Promise<SignUpOptionsResponse> {
  const body = await apiRequest<unknown>('/api/sign-up-options', signal ? { signal } : {});
  return signUpOptionsResponse.parse(body);
}

export function signUp(body: SignUpRequest): Promise<unknown> {
  return apiRequest('/api/auth/sign-up/email', { body });
}

export function signIn(body: SignInRequest): Promise<unknown> {
  return apiRequest('/api/auth/sign-in/email', { body });
}

export function signOut(): Promise<unknown> {
  return apiRequest('/api/auth/sign-out', { method: 'POST', body: {} });
}

/** Verifies the address of a mailed sign-up link and signs in; the password must be the account's. */
export function confirmEmail(body: ConfirmEmailRequest): Promise<unknown> {
  return apiRequest('/api/auth/verify-email', { body });
}

/** Approves an email change; opening the mailed link alone changes nothing. */
export function approveEmailChange(body: ApproveEmailChangeRequest): Promise<unknown> {
  return apiRequest('/api/auth/approve-email-change', { body });
}

export function resendVerification(body: ResendVerificationRequest): Promise<unknown> {
  return apiRequest('/api/auth/send-verification-email', { body });
}

export function requestPasswordReset(body: RequestPasswordResetRequest): Promise<unknown> {
  return apiRequest('/api/auth/request-password-reset', { body });
}

export function resetPassword(body: ResetPasswordRequest): Promise<unknown> {
  return apiRequest('/api/auth/reset-password', { body });
}

export function updateDisplayName(body: UpdateDisplayNameRequest): Promise<unknown> {
  return apiRequest('/api/auth/update-user', { body });
}

export function changePassword(body: ChangePasswordRequest): Promise<unknown> {
  return apiRequest('/api/auth/change-password', { body });
}

export function changeEmail(body: ChangeEmailRequest): Promise<unknown> {
  return apiRequest('/api/auth/change-email', { body });
}

/** The workspaces that block the deletion and those deleted with the account. */
export async function fetchDeletionCheck(signal?: AbortSignal): Promise<DeletionCheckResponse> {
  const body = await apiRequest<unknown>('/api/me/deletion-check', signal ? { signal } : {});
  return deletionCheckResponse.parse(body);
}

export function deleteAccount(body: DeleteAccountRequest): Promise<unknown> {
  return apiRequest('/api/auth/delete-user', { body });
}
