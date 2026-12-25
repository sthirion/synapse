import type { ControlCommand, HostStateView } from '@synapse/shared';
import { useCallback, useEffect, useRef } from 'react';

/**
 * "Start" leaves the page with the lobby, and the focus with it. After a start sent from this
 * device, a lost focus goes to "Next".
 */
export function useFocusAfterStart(status: HostStateView['status']) {
  const nextRef = useRef<HTMLButtonElement>(null);
  const started = useRef(false);

  useEffect(() => {
    if (status !== 'live' || !started.current) return;
    started.current = false;
    if (document.activeElement === document.body) nextRef.current?.focus();
  }, [status]);

  const noteCommand = useCallback((command: ControlCommand) => {
    if (command.cmd === 'start') started.current = true;
  }, []);

  return { nextRef, noteCommand };
}
