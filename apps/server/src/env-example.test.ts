import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const example = readFileSync(new URL('../../../.env.example', import.meta.url), 'utf8');

describe('.env.example', () => {
  it('lists AUTH_SECRET as a live line without a value', () => {
    expect(example).toMatch(/^AUTH_SECRET=\r?$/m);
  });

  it('loads with the empty AUTH_SECRET outside production', () => {
    expect(() => loadConfig({ NODE_ENV: 'development', AUTH_SECRET: '' })).not.toThrow();
  });

  it('lists DATA_DIR as a commented line with an explanation', () => {
    expect(example).toMatch(/^# DATA_DIR=\r?$/m);
    expect(example).toMatch(/Folder for uploaded files/);
  });

  it('lists SIGNUP_CODE as a live line without a value', () => {
    expect(example).toMatch(/^SIGNUP_CODE=\r?$/m);
  });

  it('loads with the empty SIGNUP_CODE and then leaves sign-up open', () => {
    expect(loadConfig({ NODE_ENV: 'development', SIGNUP_CODE: '' }).signUpCode).toBeUndefined();
  });

  it('lists HIBP_ENABLED as a live line without a value', () => {
    expect(example).toMatch(/^HIBP_ENABLED=\r?$/m);
  });

  it('loads with the empty HIBP_ENABLED and then enables the check', () => {
    expect(loadConfig({ NODE_ENV: 'development', HIBP_ENABLED: '' }).hibpEnabled).toBe(true);
  });
});
