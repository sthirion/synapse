import { expect, test } from './helpers/fixtures';
import { PHONE } from './support/layout';
import { hostSession, joinThroughUi, type HostedSession } from './support/live';
import { expectPhoneSlide } from './support/phone';
import { uniquePresentationTitle } from './support/presentations';

const BODY = 'Only for the big screen.';

test.describe('A participant follows in the browser under test @TEST', () => {
  let session: HostedSession | undefined;

  test.afterEach(() => session?.close());

  // Listed in the WebKit project, so that a participant follows in WebKit too.
  test('participant joins by link, sees two moves and reloads', async ({
    request,
    baseURL,
    newClientContext,
  }) => {
    // Given a started session
    session = await hostSession({
      context: await newClientContext(),
      request,
      baseURL,
      title: uniquePresentationTitle(),
      slides: ['Alpha', 'Beta', 'Gamma'].map((title) => ({ title, body: BODY })),
    });
    await session.command({ cmd: 'start' });
    const phone = await (await newClientContext({ viewport: PHONE })).newPage();

    // When
    await joinThroughUi(phone, session.code, 'Ada');

    // Then
    await expectPhoneSlide(phone, 'Alpha', BODY);

    for (const title of ['Beta', 'Gamma']) {
      // When
      await session.command({ cmd: 'next' });

      // Then
      await expectPhoneSlide(phone, title, BODY);
    }

    // When
    await phone.reload();

    // Then
    await expectPhoneSlide(phone, 'Gamma', BODY);
    await expect(phone).toHaveURL(new RegExp(`/live/${session.sessionId}$`));
  });
});
