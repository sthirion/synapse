import { readFileSync } from 'node:fs';

const SEMVER_PATTERN = /^\d+\.\d+\.\d+$/;

/** Extracts the MAJOR.MINOR.PATCH version from package.json text; throws when it is missing or malformed. */
export function parseAppVersion(packageJsonText: string): string {
  const parsed: unknown = JSON.parse(packageJsonText);
  const version =
    typeof parsed === 'object' && parsed !== null && 'version' in parsed
      ? (parsed as { version: unknown }).version
      : undefined;
  if (typeof version !== 'string' || !SEMVER_PATTERN.test(version)) {
    throw new Error('apps/server/package.json must have a MAJOR.MINOR.PATCH "version".');
  }
  return version;
}

let cachedVersion: string | undefined;

/**
 * Reads the version from apps/server/package.json on first use. It is lazy so that a bad file
 * fails inside startServer, where main() turns the error into the startup_failed line.
 */
export function getAppVersion(): string {
  cachedVersion ??= parseAppVersion(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  );
  return cachedVersion;
}
