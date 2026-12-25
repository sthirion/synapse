/** A trimmed text of a `content` config; empty when it is missing. Hosts get the config untrimmed. */
export function contentText(config: Readonly<Record<string, unknown>>, name: string): string {
  const value = config[name];
  return typeof value === 'string' ? value.trim() : '';
}
