import { describe, expect, it } from 'vitest';
import { isAllowedConnection } from './origin.js';

const PUBLIC = 'http://localhost:3300';

describe('isAllowedConnection', () => {
  it.each<[boolean, string | undefined, string | undefined, boolean]>([
    [false, PUBLIC, undefined, true],
    [true, PUBLIC, undefined, true],
    [false, 'http://evil.example', undefined, false],
    [false, 'null', 'same-origin', false],
    [true, 'http://evil.example', undefined, false],
    [true, 'null', undefined, false],
    [true, undefined, 'same-origin', false],
    [false, undefined, undefined, true],
    [false, undefined, 'same-origin', true],
    [false, undefined, 'cross-site', false],
    [false, undefined, 'same-site', false],
    [false, undefined, 'none', false],
  ])('webSocket %s, origin %s, site %s gives %s', (webSocket, origin, secFetchSite, allowed) => {
    expect(isAllowedConnection({ webSocket, origin, secFetchSite }, PUBLIC)).toBe(allowed);
  });
});
