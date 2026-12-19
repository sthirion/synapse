import { describe, expect, it } from 'vitest';
import { HealthResponse } from './health.js';

describe('HealthResponse', () => {
  it('accepts the documented example', () => {
    const response = { status: 'ok', version: '0.1.0' };
    expect(HealthResponse.parse(response)).toEqual(response);
  });

  it.each([
    ['a status other than ok', { status: 'down', version: '0.1.0' }],
    ['a missing version', { status: 'ok' }],
    ['a non-string version', { status: 'ok', version: 1 }],
  ])('rejects %s', (_name, value) => {
    expect(HealthResponse.safeParse(value).success).toBe(false);
  });
});
