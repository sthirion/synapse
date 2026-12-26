// npm run release -- <major|minor|patch>
import process from 'node:process';
import { prepareRelease } from './release-command.mjs';

try {
  const { previous, version } = prepareRelease({
    root: process.cwd(),
    args: process.argv.slice(2),
  });
  process.stdout.write(
    `Version ${previous} -> ${version}. Review the changes, commit them and open a pull request.\n`,
  );
} catch (error) {
  process.stderr.write(`Release refused: ${error.message}\n`);
  process.exitCode = 1;
}
