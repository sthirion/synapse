// Refinement marker: records in a tracker comment that a story's acceptance criteria were
// refined and approved, with a hash of the approved text. Any later edit of the AC changes the
// hash, so the story reads as stale instead of refined. Tracker-neutral: the marker is plain
// text in an inline code span, which survives markdown and HTML comment bodies alike.
import { createHash } from 'node:crypto';

const MARKER_RE = /adlc:refined ac-sha256=([0-9a-f]{64})/;

/** Normalizes AC text so formatting-only differences (CRLF, trailing spaces, blank-line runs)
 * do not change the hash. */
export function normalizeAcceptanceCriteria(text) {
  return (text ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function hashAcceptanceCriteria(text) {
  return createHash('sha256').update(normalizeAcceptanceCriteria(text), 'utf8').digest('hex');
}

export function renderRefinedMarker(hash, date) {
  return [
    `Acceptance criteria refined and approved for automated delivery (${date}).`,
    '',
    `\`adlc:refined ac-sha256=${hash}\``,
    '',
    'Editing the acceptance criteria after this point marks the story as stale: refine it again before an automated run.',
  ].join('\n');
}

/** Returns the hash from the newest marker comment, or null. `comments` are newest first. */
export function findRefinedHash(comments) {
  for (const comment of comments ?? []) {
    const match = MARKER_RE.exec(comment.markdown ?? '');
    if (match) return match[1];
  }
  return null;
}

/** `refined` (marker matches the current AC), `stale` (AC changed after the marker),
 * `unrefined` (no marker) or `no-ac` (the story has no acceptance criteria section). */
export function refinementStatus(acceptanceCriteria, comments) {
  if (!normalizeAcceptanceCriteria(acceptanceCriteria)) return 'no-ac';
  const marked = findRefinedHash(comments);
  if (!marked) return 'unrefined';
  return marked === hashAcceptanceCriteria(acceptanceCriteria) ? 'refined' : 'stale';
}
