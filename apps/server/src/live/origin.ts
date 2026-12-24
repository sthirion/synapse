export interface ConnectionHeaders {
  origin: string | undefined;
  secFetchSite: string | undefined;
  webSocket: boolean;
}

/**
 * Whether a new socket connection may continue. Browsers send no `Origin` on a same-origin `GET`,
 * which is how long polling starts; a WebSocket upgrade always carries one.
 */
export function isAllowedConnection(
  { origin, secFetchSite, webSocket }: ConnectionHeaders,
  publicOrigin: string,
): boolean {
  if (origin !== undefined) return origin === publicOrigin;
  if (webSocket) return false;
  return secFetchSite === undefined || secFetchSite === 'same-origin';
}
