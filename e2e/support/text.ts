/** Words of at most 9 letters, cut to exactly `length` characters that do not end in a space. */
export function ordinaryText(length: number, seed: number): string {
  const words = ['which', 'wonderful', 'planet', 'of', 'mountain', 'system', 'the', 'largest'];
  let text = '';
  for (let n = seed; text.length < length; n += 1) text += `${words[n % words.length]} `;
  const cut = text.slice(0, length);
  return cut.endsWith(' ') ? `${cut.slice(0, -1)}s` : cut;
}
