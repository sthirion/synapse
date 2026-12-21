// tsc only emits TypeScript output; the bundled common-password list must ship next to the code that reads it.
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { URL, fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const assets = ['auth/common-passwords.txt'];

for (const asset of assets) {
  const target = `${root}dist/${asset}`;
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(`${root}src/${asset}`, target);
}
