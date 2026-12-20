import { readFile, stat } from 'node:fs/promises';
import { statSync } from 'node:fs';
import path from 'node:path';
import type { Context } from 'hono';
import { NotFoundError } from './errors.js';
import { isApiPath, type AppEnv } from './middleware.js';

export const ASSETS_PREFIX = '/assets/';
export const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
export const NO_CACHE = 'no-cache';
const INDEX_FILE = 'index.html';
const HTML_TYPE = 'text/html; charset=utf-8';
const FALLBACK_TYPE = 'application/octet-stream';

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': HTML_TYPE,
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
};

export type ClientNotServedReason = 'missing' | 'not_configured';

/** Returns why the client cannot be served, or undefined when `staticDir` is a readable directory. */
export function checkStaticDir(staticDir: string | undefined): ClientNotServedReason | undefined {
  if (staticDir === undefined) return 'not_configured';
  try {
    return statSync(staticDir).isDirectory() ? undefined : 'missing';
  } catch {
    // A missing or unreadable folder only means the client is not served; it never fails startup.
    return 'missing';
  }
}

export function contentTypeFor(filePath: string): string {
  const extension = path.extname(filePath).toLowerCase();
  return Object.hasOwn(CONTENT_TYPES, extension)
    ? (CONTENT_TYPES[extension] as string)
    : FALLBACK_TYPE;
}

export function cacheControlFor(decodedPath: string): string {
  return decodedPath.startsWith(ASSETS_PREFIX) ? IMMUTABLE_CACHE_CONTROL : NO_CACHE;
}

/** Decodes a request path once; undefined when the encoding is malformed. */
export function decodeRequestPath(requestPath: string): string | undefined {
  try {
    return decodeURIComponent(requestPath);
  } catch {
    return undefined;
  }
}

export function isInsideRoot(root: string, target: string): boolean {
  return target === root || target.startsWith(root + path.sep);
}

/**
 * Maps a request path to a file path inside `root`. Returns undefined ("no match") for malformed
 * encoding, backslash, NUL, colon, any dot segment, or a result outside `root`. The path is decoded
 * once here; `%25` becomes `%` and is never decoded again.
 */
export function resolveStaticPath(root: string, requestPath: string): string | undefined {
  const decoded = decodeRequestPath(requestPath);
  return decoded === undefined ? undefined : resolveDecodedPath(root, decoded);
}

/**
 * Same as `resolveStaticPath` for a path that is already decoded (never decode it again).
 * Windows hardening: a segment with `~` (8.3 short names such as `ENV~1`) or ending in `.` or a space
 * (Windows strips those, so `index.html.` is `index.html`) is "no match". Real Vite names never use
 * them. Symlinks inside `root` are still followed (operator-controlled folder, ASSUMPTION-6).
 */
export function resolveDecodedPath(root: string, decoded: string): string | undefined {
  if (!decoded.startsWith('/')) return undefined;
  if (/[\\\0:]/.test(decoded)) return undefined;
  const segments = decoded.split('/').filter((segment) => segment !== '');
  const resolvedRoot = path.resolve(root);
  if (segments.some((segment) => segment.startsWith('.') || /~|[. ]$/.test(segment))) {
    return undefined;
  }
  const target = path.resolve(resolvedRoot, ...segments);
  return isInsideRoot(resolvedRoot, target) ? target : undefined;
}

async function readRegularFile(filePath: string): Promise<Buffer | undefined> {
  try {
    if (!(await stat(filePath)).isFile()) return undefined;
    return await readFile(filePath);
  } catch {
    // No such file, a directory, or an unreadable file all mean "no match"; never a 500.
    return undefined;
  }
}

function respond(c: Context<AppEnv>, body: Buffer, contentType: string, cacheControl: string) {
  const headers = {
    'Content-Type': contentType,
    'Cache-Control': cacheControl,
    'Content-Length': String(body.byteLength),
  };
  if (c.req.method === 'HEAD') return c.body(null, 200, headers);
  return c.body(new Uint8Array(body), 200, headers);
}

/** Not-found handler that serves the built client. `root` is undefined when it is not served. */
export function createStaticHandler(root: string | undefined) {
  return async (c: Context<AppEnv>): Promise<Response> => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') throw new NotFoundError();
    const requestPath = c.req.path;
    const decoded = decodeRequestPath(requestPath);
    if (isApiPath(requestPath) || (decoded !== undefined && isApiPath(decoded))) {
      throw new NotFoundError();
    }
    if (root === undefined || decoded === undefined) throw new NotFoundError();

    const filePath = resolveDecodedPath(root, decoded);
    if (filePath === undefined) throw new NotFoundError();

    const file = await readRegularFile(filePath);
    if (file) return respond(c, file, contentTypeFor(filePath), cacheControlFor(decoded));

    if (decoded.startsWith(ASSETS_PREFIX)) throw new NotFoundError();
    const index = await readRegularFile(path.join(path.resolve(root), INDEX_FILE));
    if (!index) throw new NotFoundError();
    return respond(c, index, HTML_TYPE, NO_CACHE);
  };
}
