export const CHANGELOG_FILE = 'CHANGELOG.md';
const UNRELEASED_HEADING = '## Unreleased';

const isSectionHeading = (line) => line.startsWith('## ');
const isContent = (line) => line.trim() !== '' && !/^#{3,}\s/.test(line);

/** The lines of the section that starts at the first heading accepted by `matches`, or null. */
function findSection(lines, matches) {
  const start = lines.findIndex((line) => isSectionHeading(line) && matches(line.trimEnd()));
  if (start === -1) return null;
  const next = lines.findIndex((line, index) => index > start && isSectionHeading(line));
  const end = next === -1 ? lines.length : next;
  return { start, end, body: lines.slice(start + 1, end) };
}

function trimBlankLines(lines) {
  const first = lines.findIndex((line) => line.trim() !== '');
  if (first === -1) return [];
  return lines.slice(first, lines.findLastIndex((line) => line.trim() !== '') + 1);
}

/** The text below the heading of `version`, or null when there is no entry or the entry says nothing. */
export function getVersionEntry(text, version) {
  const heading = `## ${version}`;
  const section = findSection(
    text.split(/\r?\n/),
    (line) => line === heading || line.startsWith(`${heading} - `),
  );
  if (!section || !section.body.some(isContent)) return null;
  return trimBlankLines(section.body).join('\n');
}

/** Moves the unreleased lines to a dated entry of `version` and leaves "## Unreleased" empty. */
export function moveUnreleased(text, version, date) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const section = findSection(lines, (line) => line === UNRELEASED_HEADING);
  if (!section) {
    throw new Error(`${CHANGELOG_FILE} has no "${UNRELEASED_HEADING}" heading`);
  }
  if (!section.body.some(isContent)) {
    throw new Error(`"${UNRELEASED_HEADING}" in ${CHANGELOG_FILE} is empty`);
  }
  if (findSection(lines, (line) => `${line} `.startsWith(`## ${version} `))) {
    throw new Error(`${CHANGELOG_FILE} already has an entry for ${version}`);
  }
  const rest = lines.slice(section.end);
  return [
    ...lines.slice(0, section.start + 1),
    '',
    `## ${version} - ${date}`,
    '',
    ...trimBlankLines(section.body),
    '',
    ...rest,
  ].join(eol);
}
