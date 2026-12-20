import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  IMMUTABLE_CACHE_CONTROL,
  NO_CACHE,
  cacheControlFor,
  checkStaticDir,
  contentTypeFor,
  decodeRequestPath,
  isInsideRoot,
  resolveDecodedPath,
  resolveStaticPath,
} from './static.js';

const INDEX = '<html>index</html>';

let tmp: string;
let root: string;

beforeAll(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'synapse-static-'));
  root = path.join(tmp, 'static');
  mkdirSync(path.join(root, 'assets'), { recursive: true });
  mkdirSync(path.join(root, '.git'), { recursive: true });
  writeFileSync(path.join(root, 'index.html'), INDEX);
  writeFileSync(path.join(root, 'favicon.svg'), '<svg/>');
  writeFileSync(path.join(root, 'download.xyz'), 'bin');
  writeFileSync(path.join(root, 'assets', 'app-abc123.js'), 'console.log(1)');
  writeFileSync(path.join(root, '.env'), 'SECRET=1');
  writeFileSync(path.join(root, '.git', 'config'), 'git');
  writeFileSync(path.join(tmp, 'secret.txt'), 'sentinel-secret-content');
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe('resolveStaticPath', () => {
  const noMatch = [
    '/../secret.txt',
    '/a/../../secret.txt',
    '/..\\secret.txt',
    '/assets\\app-abc123.js',
    '/a\\b',
    '/%2e%2e/secret.txt',
    '/%2E%2E/secret.txt',
    '/ENV~1',
    '/GIT~1/config',
    '/index.html.',
    '/index.html ',
    '/assets/x.js.',
    '/..%2fsecret.txt',
    '/assets/..%2F..%2Fsecret.txt',
    '/index.html%00.png',
    '/C:/Windows/win.ini',
    '/index.html::$DATA',
    '/%3A',
    '/%E0%A4%A',
    '/.env',
    '/.git/config',
    '/assets/.hidden.js',
    'no-leading-slash',
  ];

  it.each(noMatch)('returns no match for %s', (input) => {
    expect(resolveStaticPath(root, input)).toBeUndefined();
  });

  it('resolves a plain path inside the root', () => {
    expect(resolveStaticPath(root, '/assets/app-abc123.js')).toBe(
      path.join(root, 'assets', 'app-abc123.js'),
    );
  });

  it.each(['/assets/index-DrxA9zJf.css', '/favicon.svg', '/assets/app-abc123.js'])(
    'still resolves the Vite output name %s',
    (input) => {
      expect(resolveStaticPath(root, input)).toBe(path.join(root, ...input.split('/').slice(1)));
    },
  );

  it.each(['/CON', '/NUL', '/assets/aux'])(
    'resolves the device name %s like any other file name inside the root',
    (input) => {
      expect(resolveStaticPath(root, input)).toBe(path.join(root, ...input.split('/').slice(1)));
    },
  );

  it('resolves the root path to the root folder', () => {
    expect(resolveStaticPath(root, '/')).toBe(path.resolve(root));
  });

  it('decodes a double-encoded dot only once', () => {
    expect(resolveStaticPath(root, '/%252e%252e/secret.txt')).toBe(
      path.join(root, '%2e%2e', 'secret.txt'),
    );
  });
});

describe('isInsideRoot', () => {
  it('rejects a sibling folder that shares the root name as prefix', () => {
    const target = path.join(tmp, 'static-other', 'x');

    expect(isInsideRoot(root, target)).toBe(false);
  });

  it('accepts a child of the root', () => {
    expect(isInsideRoot(root, path.join(root, 'x'))).toBe(true);
  });
});

describe('resolveDecodedPath', () => {
  it('does not decode an already-decoded %2e%2e a second time', () => {
    expect(resolveDecodedPath(root, '/%2e%2e/secret.txt')).toBe(
      path.join(root, '%2e%2e', 'secret.txt'),
    );
  });
});

describe('decodeRequestPath', () => {
  it('returns undefined for malformed encoding', () => {
    expect(decodeRequestPath('/%E0%A4%A')).toBeUndefined();
  });
});

describe('contentTypeFor', () => {
  it.each([
    ['a.html', 'text/html; charset=utf-8'],
    ['a.mjs', 'text/javascript; charset=utf-8'],
    ['a.PNG', 'image/png'],
    ['a.webmanifest', 'application/manifest+json; charset=utf-8'],
    ['a.xyz', 'application/octet-stream'],
    ['noextension', 'application/octet-stream'],
    ['a.constructor', 'application/octet-stream'],
  ])('maps %s to %s', (file, expected) => {
    expect(contentTypeFor(file)).toBe(expected);
  });
});

describe('cacheControlFor', () => {
  it('marks files under /assets/ immutable', () => {
    expect(cacheControlFor('/assets/app.js')).toBe(IMMUTABLE_CACHE_CONTROL);
  });

  it('marks other files no-cache', () => {
    expect(cacheControlFor('/favicon.svg')).toBe(NO_CACHE);
    expect(cacheControlFor('/assetsx/app.js')).toBe(NO_CACHE);
  });
});

describe('checkStaticDir', () => {
  it('reports not_configured when unset', () => {
    expect(checkStaticDir(undefined)).toBe('not_configured');
  });

  it('reports missing for a path that does not exist', () => {
    expect(checkStaticDir(path.join(tmp, 'nope'))).toBe('missing');
  });

  it('reports missing for a regular file', () => {
    expect(checkStaticDir(path.join(root, 'index.html'))).toBe('missing');
  });

  it('reports nothing for a directory', () => {
    expect(checkStaticDir(root)).toBeUndefined();
  });
});
