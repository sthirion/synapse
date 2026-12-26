const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export const RELEASE_LEVELS = ['major', 'minor', 'patch'];

/** True only for a plain MAJOR.MINOR.PATCH string; pre-release and build suffixes are not used here. */
export function isVersion(value) {
  return typeof value === 'string' && VERSION_PATTERN.test(value);
}

function parts(version) {
  if (!isVersion(version)) {
    throw new Error(`"${version}" is not a MAJOR.MINOR.PATCH version`);
  }
  return version.split('.').map(Number);
}

/** Negative when `left` is lower than `right`, positive when higher, 0 when equal. */
export function compareVersions(left, right) {
  const a = parts(left);
  const b = parts(right);
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

export function bumpVersion(version, level) {
  const [major, minor, patch] = parts(version);
  if (level === 'major') return `${major + 1}.0.0`;
  if (level === 'minor') return `${major}.${minor + 1}.0`;
  if (level === 'patch') return `${major}.${minor}.${patch + 1}`;
  throw new Error(`"${level}" is not one of ${RELEASE_LEVELS.join(', ')}`);
}
