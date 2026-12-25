import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

export const CONTROLS_HIDE_MS = 3000;
const ACTIVITY_EVENTS = ['pointermove', 'pointerdown', 'keydown'] as const;

function subscribe(onChange: () => void): () => void {
  document.addEventListener('fullscreenchange', onChange);
  return () => document.removeEventListener('fullscreenchange', onChange);
}

const isActive = () => Boolean(document.fullscreenElement);

const isSupported = () =>
  Boolean(document.fullscreenEnabled) &&
  typeof document.documentElement.requestFullscreen === 'function';

/** True after `CONTROLS_HIDE_MS` in full screen without pointer movement or a key press. */
function useIdle(active: boolean): boolean {
  const [idle, setIdle] = useState(false);
  if (!active && idle) setIdle(false);

  useEffect(() => {
    if (!active) return;
    let timer = setTimeout(() => setIdle(true), CONTROLS_HIDE_MS);
    const wake = () => {
      clearTimeout(timer);
      setIdle(false);
      timer = setTimeout(() => setIdle(true), CONTROLS_HIDE_MS);
    };
    for (const event of ACTIVITY_EVENTS) window.addEventListener(event, wake);
    return () => {
      clearTimeout(timer);
      for (const event of ACTIVITY_EVENTS) window.removeEventListener(event, wake);
    };
  }, [active]);

  return active && idle;
}

/** The whole document goes full screen, so it stays that way whatever the page shows. */
export function useFullScreen() {
  const active = useSyncExternalStore(subscribe, isActive);
  const idle = useIdle(active);
  const [refused, setRefused] = useState(false);

  const toggle = useCallback(async () => {
    setRefused(false);
    try {
      if (isActive()) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      // Leaving cannot be refused in a way the viewer could act on.
      if (!isActive()) setRefused(true);
    }
  }, []);

  return { supported: isSupported(), active, idle, refused, toggle };
}
