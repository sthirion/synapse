import type { QueryClient } from '@tanstack/react-query';
import { QUERY_KEYS } from '../constants/queryKeys';
import type { FormErrors } from '../hooks/useFormSubmit';
import type { ApiRequestError } from './api';

/** The server no longer knows the session (ended on another device, for example). */
export function isUnauthenticated(error: ApiRequestError): boolean {
  return error.status === 401 || error.code === 'unauthenticated';
}

/** No field or form message: the redirect to sign-in is the only feedback. Pure; the reset is `endSessionWhenUnauthenticated`. */
export function mapUnauthenticated<Field extends string>(
  error: ApiRequestError,
): FormErrors<Field> | undefined {
  return isUnauthenticated(error) ? { fields: {} } : undefined;
}

/**
 * Turns the session cache to signed out after a `401`; `RequireAuth` then redirects to sign-in.
 * The in-flight session fetch is cancelled first so it cannot restore a signed-in cache.
 */
export function endSessionWhenUnauthenticated(queryClient: QueryClient, error: ApiRequestError) {
  if (!isUnauthenticated(error)) return;
  void queryClient.cancelQueries({ queryKey: QUERY_KEYS.me }).then(() => {
    queryClient.setQueryData(QUERY_KEYS.me, null);
  });
}
