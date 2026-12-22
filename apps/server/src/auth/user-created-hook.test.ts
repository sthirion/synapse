import { describe, expect, it, vi } from 'vitest';
import type { Logger } from '../logger.js';
import { createUserCreatedHook } from './auth.js';

function fakeLogger(): Logger & { warn: ReturnType<typeof vi.fn> } {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

describe('createUserCreatedHook', () => {
  it('calls the workspace step with the new user id', async () => {
    const step = vi.fn();

    await createUserCreatedHook(fakeLogger(), step)({ id: 'user-1' });

    expect(step).toHaveBeenCalledWith('user-1');
  });

  it('resolves and logs a warning with the user id only when the step throws', async () => {
    const logger = fakeLogger();
    const step = vi.fn(() => {
      throw new Error('boom for ada@example.com');
    });

    await expect(createUserCreatedHook(logger, step)({ id: 'user-1' })).resolves.toBeUndefined();

    expect(logger.warn).toHaveBeenCalledExactlyOnceWith('personal_workspace_failed', {
      userId: 'user-1',
    });
  });

  it('does nothing when there is no step', async () => {
    const logger = fakeLogger();

    await createUserCreatedHook(logger, undefined)({ id: 'user-1' });

    expect(logger.warn).not.toHaveBeenCalled();
  });
});
