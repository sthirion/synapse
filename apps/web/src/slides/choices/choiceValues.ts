/** Reads of answers and results that tolerate any value: views receive them as they come. */

export const recordOf = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

export const countOf = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;

/** The option ids of an answer; none when it cannot be read. */
export function answerIds(answer: unknown): ReadonlySet<string> {
  const { optionIds } = recordOf(answer);
  if (!Array.isArray(optionIds)) return new Set();
  return new Set((optionIds as unknown[]).filter((id) => typeof id === 'string'));
}
