// CI: fails and names the file when a version place differs or the changelog entry is missing.
import process from 'node:process';
import { checkVersions } from './version-files.mjs';

const problems = checkVersions(process.cwd());
if (problems.length > 0) {
  process.stderr.write(`Version check failed:\n${problems.join('\n')}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write('Version check passed.\n');
}
