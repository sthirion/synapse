const STORAGE_KEY = 'synapse.lastWorkspaceId';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The remembered workspace id, or `undefined` when missing, not a UUID or storage is unavailable. */
export function readLastWorkspaceId(): string | undefined {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return value !== null && UUID.test(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

export function writeLastWorkspaceId(id: string): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // Storage disabled: the personal workspace is the fallback.
  }
}

/** Removes the remembered id when it is `id`; another workspace's id stays. */
export function clearLastWorkspaceId(id: string): void {
  try {
    if (window.localStorage.getItem(STORAGE_KEY) === id)
      window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage disabled: nothing to clear.
  }
}
