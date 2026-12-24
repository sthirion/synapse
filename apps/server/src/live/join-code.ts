import { randomInt } from 'node:crypto';
import { JOIN_CODE_LENGTH } from '@synapse/shared';

export const MAX_JOIN_CODE_PICKS = 20;

export type JoinCodePicker = () => string;

/** Six digits from `000000` to `999999`, leading zeros kept. */
export const pickJoinCode: JoinCodePicker = () =>
  randomInt(0, 10 ** JOIN_CODE_LENGTH)
    .toString()
    .padStart(JOIN_CODE_LENGTH, '0');

/** A server fault (`500`); the message names no code, because it is logged. */
export class JoinCodeUnavailableError extends Error {
  constructor() {
    super('No free join code was found.');
    this.name = 'JoinCodeUnavailableError';
  }
}

/** Picks until a code is free; gives up after `MAX_JOIN_CODE_PICKS` taken picks. */
export function pickFreeJoinCode(pick: JoinCodePicker, isTaken: (code: string) => boolean): string {
  for (let attempt = 0; attempt < MAX_JOIN_CODE_PICKS; attempt += 1) {
    const code = pick();
    if (!isTaken(code)) return code;
  }
  throw new JoinCodeUnavailableError();
}
