import { expect, type APIRequestContext } from '@playwright/test';

export type MailKind =
  | 'verify-email'
  | 'reset-password'
  | 'change-email-approve'
  | 'change-email-verify'
  | 'account-deleted'
  | 'workspace-invitation';

export interface OutboxMessage {
  readonly kind: string;
  readonly subject: string;
  readonly text: string;
  readonly links: readonly string[];
  readonly sentAt: string;
}

export interface WaitForMailOptions {
  /** How many messages of the kind must have arrived (default 1), for example 2 for the unverified sign-in. */
  readonly minCount?: number;
  /** At most 10 seconds. */
  readonly timeoutMs?: number;
}

const MAX_TIMEOUT_MS = 10_000;
const POLL_INTERVALS_MS = [100, 200, 400, 800];

async function allMessages(request: APIRequestContext, email: string): Promise<OutboxMessage[]> {
  const response = await request.get('/api/dev/outbox', { params: { to: email } });
  if (!response.ok()) throw new Error(`The outbox answered ${response.status()}`);
  const body = (await response.json()) as { messages: OutboxMessage[] };
  return body.messages;
}

async function messagesOfKind(
  request: APIRequestContext,
  email: string,
  kind: MailKind,
): Promise<OutboxMessage[]> {
  return (await allMessages(request, email)).filter((message) => message.kind === kind);
}

/** All messages of a kind for an address, polled until `minCount` arrived. Names the kind on timeout. */
export async function waitForMessages(
  request: APIRequestContext,
  email: string,
  kind: MailKind,
  options: WaitForMailOptions = {},
): Promise<OutboxMessage[]> {
  const minCount = options.minCount ?? 1;
  const timeout = Math.min(options.timeoutMs ?? MAX_TIMEOUT_MS, MAX_TIMEOUT_MS);
  let latest: OutboxMessage[] = [];
  let fetchError: unknown;
  try {
    await expect
      .poll(
        async () => {
          try {
            latest = await messagesOfKind(request, email, kind);
            fetchError = undefined;
          } catch (error) {
            fetchError = error;
            throw error;
          }
          return latest.length;
        },
        { timeout, intervals: POLL_INTERVALS_MS },
      )
      .toBeGreaterThanOrEqual(minCount);
  } catch (error) {
    if (fetchError !== undefined) {
      throw new Error(`Could not read the outbox while waiting for a "${kind}" message.`, {
        cause: error,
      });
    }
    throw new Error(
      `No "${kind}" message (at least ${minCount}) reached the outbox within ${timeout} ms; found ${latest.length}.`,
      { cause: error },
    );
  }
  return latest;
}

/** The first link of the latest message of `kind` for the address. */
export async function waitForMailLink(
  request: APIRequestContext,
  email: string,
  kind: Exclude<MailKind, 'account-deleted'>,
  options: WaitForMailOptions = {},
): Promise<string> {
  const messages = await waitForMessages(request, email, kind, options);
  const link = messages.at(-1)?.links[0];
  if (!link) throw new Error(`The latest "${kind}" message has no link.`);
  return link;
}

/** The latest `account-deleted` message itself: it carries no link. */
export async function waitForAccountDeleted(
  request: APIRequestContext,
  email: string,
  options: WaitForMailOptions = {},
): Promise<OutboxMessage> {
  const messages = await waitForMessages(request, email, 'account-deleted', options);
  const message = messages.at(-1);
  if (!message) throw new Error('No "account-deleted" message.');
  return message;
}

/** How many messages of any kind sit in the address's outbox right now (for absence checks). */
export async function countMessages(request: APIRequestContext, email: string): Promise<number> {
  return (await allMessages(request, email)).length;
}
