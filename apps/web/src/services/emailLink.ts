/**
 * The new address named by an email change link, to show it before the change is approved. It is
 * read without checking the signature: the server checks the token when the button is pressed.
 */
export function newEmailOfLink(token: string): string | null {
  const payload = token.split('.')[1];
  if (!payload) return null;
  try {
    const binary = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    const claims: unknown = JSON.parse(new TextDecoder().decode(bytes));
    const email = (claims as { updateTo?: unknown } | null)?.updateTo;
    return typeof email === 'string' && email !== '' ? email : null;
  } catch {
    return null;
  }
}
