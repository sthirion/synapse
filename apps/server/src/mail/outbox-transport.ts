import type { Logger } from '../logger.js';
import type { MailKind, MailMessage, MailTransport } from './types.js';

export const OUTBOX_CAPACITY = 100;

const URL_PATTERN = /https?:\/\/\S+/g;

export interface OutboxMessage {
  to: string;
  kind: MailKind;
  subject: string;
  text: string;
  links: string[];
  sentAt: string;
}

export interface OutboxStore {
  add(message: OutboxMessage): void;
  /** Messages for one address, oldest first. */
  listFor(to: string): OutboxMessage[];
}

export function normalizeAddress(address: string): string {
  return address.trim().toLowerCase();
}

/** Keeps the newest `capacity` messages across all addresses. */
export function createOutboxStore(capacity: number = OUTBOX_CAPACITY): OutboxStore {
  const messages: OutboxMessage[] = [];
  return {
    add(message) {
      messages.push(message);
      if (messages.length > capacity) messages.splice(0, messages.length - capacity);
    },
    listFor(to) {
      const address = normalizeAddress(to);
      return messages.filter((message) => message.to === address);
    },
  };
}

export function extractLinks(text: string): string[] {
  return text.match(URL_PATTERN) ?? [];
}

export function createOutboxTransport(
  store: OutboxStore,
  logger: Logger,
  now: () => Date = () => new Date(),
  /** Links hold tokens: only development logs them. */
  logLinks = true,
): MailTransport {
  return {
    send(message: MailMessage): Promise<void> {
      const links = extractLinks(message.text);
      store.add({
        to: normalizeAddress(message.to),
        kind: message.kind,
        subject: message.subject,
        text: message.text,
        links,
        sentAt: now().toISOString(),
      });
      // Never log the recipient address.
      logger.info(
        'mail_captured',
        logLinks ? { kind: message.kind, links } : { kind: message.kind },
      );
      return Promise.resolve();
    },
  };
}
