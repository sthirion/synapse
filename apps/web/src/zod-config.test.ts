import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import './zod-config';

describe('zod-config', () => {
  it('turns on jitless mode so Zod never probes new Function', () => {
    expect(z.config().jitless).toBe(true);
  });
});
