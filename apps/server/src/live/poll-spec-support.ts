import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import type { SlideSeed, TestClient } from './socket-spec-support.js';

/** Shared by the poll specs (excluded from the build). */

export const QUESTION = 'zq-question-95';

export interface PollSeedOptions {
  multiple?: boolean;
  hideResults?: boolean;
  count?: number;
}

/** A poll slide whose option texts are `zq-option-N`. */
export function pollSeed({
  multiple = false,
  hideResults = false,
  count = 2,
}: PollSeedOptions = {}) {
  const options = Array.from({ length: count }, (_, index) => ({
    id: randomUUID(),
    text: `zq-option-${index}`,
  }));
  const seed: SlideSeed = {
    type: 'poll',
    config: { title: QUESTION, options, multiple, hideResults },
  };
  return { seed, options, ids: options.map(({ id }) => id), multiple, hideResults };
}

export interface PollResultsMessage {
  slideId: string;
  results: { answered: number; counts: Record<string, number> };
}

/** No raw message so far to these participants holds results or `hideResults`. */
export function expectNoResults(phones: TestClient[]): void {
  for (const phone of phones) {
    expect(phone.log.length).toBeGreaterThan(0);
    expect(phone.all('results')).toEqual([]);
    expect(JSON.stringify(phone.log)).not.toMatch(/hideResults|"results":|"counts"/);
  }
}
