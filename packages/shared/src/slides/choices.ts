import { z } from 'zod';
import type { SlideAggregator } from './live.js';

/** What the types with a list of options to choose from share: quiz and poll. */

export interface ChoiceResponse {
  optionIds: string[];
}

export interface ChoiceResults {
  answered: number;
  /** Every option id of the slide, `0` included. */
  counts: Record<string, number>;
}

export const distinct = (values: readonly string[]): boolean =>
  new Set(values).size === values.length;

/** A draft's list of 0 to `max` options with distinct ids. */
export const optionList = <TOption extends z.ZodType<{ id: string }>>(
  option: TOption,
  max: number,
) =>
  z
    .array(option)
    .max(max)
    .refine((options) => distinct(options.map(({ id }) => id)), {
      message: 'Option ids must be distinct.',
    })
    .default(() => []);

/** An answer of 1 to `max` distinct option ids. */
export const choiceResponse = (max: number) =>
  z.strictObject({
    optionIds: z
      .array(z.uuid())
      .min(1)
      .max(max)
      .refine(distinct, { message: 'Option ids must be distinct.' }),
  });

export const trimmed = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/**
 * The entries of a list that are objects. A host's big screen builds the role config in the browser
 * from the config as received, so anything but a list gives no entries.
 */
export const objectEntries = <TOption>(options: readonly TOption[]): Partial<TOption>[] =>
  Array.isArray(options)
    ? (options as unknown[]).filter(
        (entry): entry is Partial<TOption> => typeof entry === 'object' && entry !== null,
      )
    : [];

export function createChoiceAggregator(
  options: readonly { id: string }[],
): SlideAggregator<ChoiceResponse, ChoiceResults> {
  const answers = new Map<string, readonly string[]>();
  return {
    add: (participantId, { optionIds }) => void answers.set(participantId, optionIds),
    remove: (participantId) => void answers.delete(participantId),
    results: () => {
      const counts = new Map(options.map(({ id }) => [id, 0]));
      for (const optionIds of answers.values()) {
        for (const id of optionIds) {
          const count = counts.get(id);
          if (count !== undefined) counts.set(id, count + 1);
        }
      }
      return { answered: answers.size, counts: Object.fromEntries(counts) };
    },
  };
}
