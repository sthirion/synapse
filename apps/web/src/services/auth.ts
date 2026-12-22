import {
  meResponse,
  type MeResponse,
  type RequestPasswordResetRequest,
  type ResendVerificationRequest,
  type ResetPasswordRequest,
  type SignInRequest,
  type SignUpRequest,
} from '@synapse/shared';
import { ApiRequestError, apiRequest } from './api';

export const VERIFY_CALLBACK = '/verify-email';
export const RESET_CALLBACK = '/reset-password';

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

export function signUp(body: SignUpRequest): Promise<unknown> {
  return apiRequest('/api/auth/sign-up/email', { body });
}

export function signIn(body: SignInRequest): Promise<unknown> {
  return apiRequest('/api/auth/sign-in/email', { body });
}

export function signOut(): Promise<unknown> {
  return apiRequest('/api/auth/sign-out', { method: 'POST', body: {} });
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
