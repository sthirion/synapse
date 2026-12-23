const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MONTH = 30 * DAY;
const YEAR = 365 * DAY;

export type RelativeUnit = 'second' | 'minute' | 'hour' | 'day' | 'month' | 'year';

const UNITS: readonly (readonly [RelativeUnit, number])[] = [
  ['year', YEAR],
  ['month', MONTH],
  ['day', DAY],
  ['hour', HOUR],
  ['minute', MINUTE],
];

/** How long ago, in the largest whole unit; a time ahead of the browser clock counts as now. */
export function relativeTime(
  then: Date,
  now: Date,
): { readonly unit: RelativeUnit; readonly value: number } {
  const seconds = Math.max(0, Math.floor((now.getTime() - then.getTime()) / 1000));
  for (const [unit, size] of UNITS) {
    if (seconds >= size) return { unit, value: -Math.floor(seconds / size) };
  }
  return { unit: 'second', value: seconds === 0 ? 0 : -seconds };
}
