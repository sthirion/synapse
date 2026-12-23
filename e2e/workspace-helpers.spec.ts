import { randomUUID } from 'node:crypto';
import { expect, test } from './helpers/fixtures';
import { createSignedInHost } from './helpers/host';
import { addMember, createWorkspace } from './support/workspaces';

test.describe('Workspace helpers fail fast @TEST', () => {
  test('createWorkspace without a session names the route, the status and the error code', async ({
    request,
    baseURL,
  }) => {
    // Given
    const visitor = { request, baseURL: baseURL ?? '' };

    // When
    const failure = createWorkspace(visitor);

    // Then
    await expect(failure).rejects.toThrow(
      'POST /api/workspaces answered 401 with error code "unauthenticated".',
    );
  });

  test('addMember for a workspace the owner is not a member of names the route, the status and the error code', async ({
    page,
    request,
    baseURL,
    newClientContext,
  }) => {
    // Given
    await createSignedInHost(page, request);
    const workspaceId = randomUUID();
    const owner = {
      api: { request: page.request, baseURL: baseURL ?? '' },
      workspace: { id: workspaceId, name: 'Not mine' },
      outbox: request,
      newClientContext,
    };

    // When
    const failure = addMember(owner, 'viewer');

    // Then
    await expect(failure).rejects.toThrow(
      `POST /api/workspaces/${workspaceId}/invitations answered 404 with error code "workspace_not_found".`,
    );
  });
});
