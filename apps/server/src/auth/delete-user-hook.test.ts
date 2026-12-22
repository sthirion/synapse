import { APIError } from 'better-auth/api';
import { describe, expect, it, vi } from 'vitest';
import type { Logger } from '../logger.js';
import { createBeforeDeleteHook, OWNS_SHARED_WORKSPACES_LIBRARY_CODE } from './delete-user-hook.js';

function fakeLogger(): Logger & { info: ReturnType<typeof vi.fn> } {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

const REQUEST_ID = '0b9f3f0e-5c1e-4c0e-9d4c-1a2b3c4d5e6f';
const requestWithId = (id: string) =>
  new Request('http://x.test/', { headers: { 'X-Request-Id': id } });

const blockingList = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `w${index}`,
    name: 'Secret name',
    memberCount: 2,
  }));

describe('createBeforeDeleteHook', () => {
  it('refuses with a 409 library error when the check lists a blocking workspace', async () => {
    const source = {
      deletionCheck: vi.fn(() => ({ blocking: blockingList(1), deletedWithAccount: [] })),
    };

    const failure = await createBeforeDeleteHook(
      fakeLogger(),
      source,
    )({ id: 'u1' }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(APIError);
    expect(failure).toMatchObject({
      statusCode: 409,
      body: { code: OWNS_SHARED_WORKSPACES_LIBRARY_CODE },
    });
    expect(source.deletionCheck).toHaveBeenCalledExactlyOnceWith('u1');
  });

  it('resolves when only workspaces deleted with the account are listed', async () => {
    const source = {
      deletionCheck: () => ({ blocking: [], deletedWithAccount: [{ id: 'w1', name: 'solo' }] }),
    };
    const logger = fakeLogger();

    await expect(createBeforeDeleteHook(logger, source)({ id: 'u1' })).resolves.toBeUndefined();

    expect(logger.info).not.toHaveBeenCalled();
  });

  it('logs one account_deletion_blocked line with request id, user id and count only', async () => {
    const logger = fakeLogger();
    const source = { deletionCheck: () => ({ blocking: blockingList(2), deletedWithAccount: [] }) };

    await createBeforeDeleteHook(logger, source)({ id: 'u1' }, requestWithId(REQUEST_ID)).catch(
      () => undefined,
    );

    expect(logger.info).toHaveBeenCalledExactlyOnceWith('account_deletion_blocked', {
      requestId: REQUEST_ID,
      userId: 'u1',
      blockingCount: 2,
    });
  });

  it('leaves the request id out when it is missing or unsafe', async () => {
    const logger = fakeLogger();
    const source = { deletionCheck: () => ({ blocking: blockingList(1), deletedWithAccount: [] }) };
    const hook = createBeforeDeleteHook(logger, source);

    await hook({ id: 'u1' }).catch(() => undefined);
    await hook({ id: 'u1' }, requestWithId('bad id\u0007')).catch(() => undefined);

    expect(logger.info).toHaveBeenNthCalledWith(1, 'account_deletion_blocked', {
      userId: 'u1',
      blockingCount: 1,
    });
    expect(logger.info).toHaveBeenNthCalledWith(2, 'account_deletion_blocked', {
      userId: 'u1',
      blockingCount: 1,
    });
  });

  it('carries no workspace name or id in the refusal message', async () => {
    const source = { deletionCheck: () => ({ blocking: blockingList(1), deletedWithAccount: [] }) };

    const failure = (await createBeforeDeleteHook(
      fakeLogger(),
      source,
    )({ id: 'u1' }).catch((error: unknown) => error)) as APIError;

    expect(failure.message).not.toMatch(/Secret|w0|u1/);
  });
});
