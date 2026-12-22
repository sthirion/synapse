export const QUERY_KEYS = {
  me: ['me'],
  /** One key per dialog opening, so a check is never reused from an earlier opening. */
  deletionCheck: (opening: number) => ['deletion-check', opening] as const,
} as const;
