/**
 * An error for the live logs: its name and code only. A message or stack can quote a stored value
 * (a nickname, a title, slide content), so neither is logged.
 */
export function safeError(error: unknown): { name: string; code?: string } {
  if (!(error instanceof Error)) return { name: 'NonError' };
  const { code } = error as { code?: unknown };
  return { name: error.name, ...(typeof code === 'string' ? { code } : {}) };
}
