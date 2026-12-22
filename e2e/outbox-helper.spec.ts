import { expect, test } from './helpers/fixtures';
import { uniqueEmail } from './helpers/identity';
import { waitForMailLink } from './helpers/outbox';

const SHORT_TIMEOUT_MS = 500;

test.describe('Outbox helper @TEST', () => {
  test('gives up with a message that names the mail kind', async ({ request }) => {
    // Given
    const email = uniqueEmail();

    // When
    const failure = waitForMailLink(request, email, 'reset-password', {
      timeoutMs: SHORT_TIMEOUT_MS,
    });

    // Then
    await expect(failure).rejects.toThrow(/No "reset-password" message/);
  });
});
