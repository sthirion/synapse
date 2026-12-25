import type { ControlCommand } from '@synapse/shared';
import { useCallback, useRef, useState } from 'react';
import type { MessageKey } from '../services/validation';
import type { LiveFailure, LiveOutcome } from './useLiveSession';

const MOVES: ReadonlySet<ControlCommand['cmd']> = new Set(['start', 'next', 'prev', 'goTo']);

const MESSAGES: Partial<Record<LiveFailure, MessageKey>> = {
  not_connected: 'sessions.command.notConnected',
  timeout: 'sessions.command.timeout',
  invalid_command: 'sessions.command.invalid',
  rate_limited: 'sessions.command.rateLimited',
  forbidden: 'sessions.command.forbidden',
};

export interface CommandError {
  readonly message: MessageKey;
  /** Changes with every failure, so a repeated one is announced again. */
  readonly key: number;
}

/**
 * Sends host commands. Nothing is repeated, and a moving command waits for the one before it, so a
 * double press cannot skip a slide.
 */
export function useHostCommands(
  emitControl: (command: ControlCommand) => Promise<LiveOutcome>,
  onEnded: () => void,
) {
  const [error, setError] = useState<CommandError | null>(null);
  const moving = useRef(false);
  const failures = useRef(0);

  const send = useCallback(
    async (command: ControlCommand): Promise<LiveOutcome | null> => {
      const moves = MOVES.has(command.cmd);
      if (moves && moving.current) return null;
      if (moves) moving.current = true;
      setError(null);
      const outcome = await emitControl(command);
      if (moves) moving.current = false;
      if (outcome.ok) return outcome;
      if (outcome.error === 'session_ended') onEnded();
      else {
        failures.current += 1;
        const message = MESSAGES[outcome.error] ?? 'presentationErrors.generic';
        setError({ message, key: failures.current });
      }
      return outcome;
    },
    [emitControl, onEnded],
  );

  return { send, error };
}
