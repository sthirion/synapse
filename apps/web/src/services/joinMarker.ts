import { joinCodeSchema } from '@synapse/shared';

// Remembers that this browser joined a session: the session id and its code, nothing about the person.
const keyFor = (sessionId: string) => `synapse.join.${sessionId}`;

export function readJoinMarker(sessionId: string): string | null {
  try {
    const parsed = joinCodeSchema.safeParse(window.localStorage.getItem(keyFor(sessionId)));
    return parsed.success ? parsed.data : null;
  } catch {
    // Storage is blocked: the person sees the form, and the server returns them to their seat.
    return null;
  }
}

export function saveJoinMarker(sessionId: string, code: string): void {
  try {
    window.localStorage.setItem(keyFor(sessionId), code);
  } catch {
    // Storage is blocked or full; joining works without the marker.
  }
}

export function clearJoinMarker(sessionId: string): void {
  try {
    window.localStorage.removeItem(keyFor(sessionId));
  } catch {
    // Storage is blocked, so there is no marker to clear.
  }
}
