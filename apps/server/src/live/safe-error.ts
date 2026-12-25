/**
 * An error for the live logs: its name and code only. A message or stack can quote a stored value
 * (a nickname, a title, slide content), so neither is logged. Drizzle wraps a database error, so
 * the driver's code is read from the cause.
 */
export function safeError(error: unknown): { name: string; code?: string } {
  if (!(error instanceof Error)) return { name: 'NonError' };
  const code = codeOf(error) ?? codeOf(error.cause);
  return { name: error.name, ...(code === undefined ? {} : { code }) };
}

/** The one word an error gets on a line that holds only ids, counts and a reason. */
export function errorReason(error: unknown): string {
  const { name, code } = safeError(error);
  return code ?? name;
}

function codeOf(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' ? code : undefined;
}
