import type { EditorStore } from './editorStore';

export const SAVE_WAIT_MS = 5000;

/**
 * Sends pending edits and waits until the server has everything, a running image upload included.
 * `false` when that takes too long, or saving has stopped, is held back or an upload failed.
 */
export function waitUntilSaved(store: EditorStore, timeoutMs = SAVE_WAIT_MS): Promise<boolean> {
  return new Promise((resolve) => {
    let uploaded = false;

    // Only reached through `check`, which first runs after both constants below exist.
    function finish(saved: boolean) {
      clearTimeout(timer);
      unsubscribe();
      resolve(saved);
    }

    function check() {
      const { stop, status, pending, uploading, uploadError } = store.getSnapshot();
      uploaded ||= uploading;
      if (stop || status === 'held' || (uploaded && !uploading && uploadError)) finish(false);
      else if (!pending && !uploading) finish(true);
    }

    store.flush();
    const unsubscribe = store.subscribe(check);
    const timer = setTimeout(() => finish(false), timeoutMs);
    check();
  });
}
