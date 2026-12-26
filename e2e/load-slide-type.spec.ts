import { loadSlideType } from './load/load-slide-type.mjs';
import { expect, test } from './helpers/fixtures';
import { createPresentationByApi, uniquePresentationTitle } from './support/presentations';
import { signedInHost } from './support/sessions';
import { callApi } from './support/workspaces';

test.describe('Load-only slide type @TEST', () => {
  test('a server started with npm start answers 400 unknown_slide_type to it', async ({
    page,
    request,
    baseURL,
  }) => {
    // Given
    const host = await signedInHost(page, request, baseURL);
    const deck = await createPresentationByApi(
      host.api,
      host.workspaceId,
      uniquePresentationTitle(),
    );

    // When
    const added = callApi(
      host.api,
      'POST',
      `/api/workspaces/${host.workspaceId}/presentations/${deck.id}/slides`,
      { type: loadSlideType.type },
      { 'If-Match': String(deck.version) },
    );

    // Then
    await expect(added).rejects.toMatchObject({ status: 400, code: 'unknown_slide_type' });
  });
});
