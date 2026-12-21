import type { Config } from '../config.js';
import type { Logger } from '../logger.js';
import { createOutboxTransport, type OutboxStore } from './outbox-transport.js';
import { createSmtpTransport } from './smtp-transport.js';
import type { MailMessage, MailService, MailTransport } from './types.js';

/**
 * Wraps a transport so a delivery failure never reaches the caller. The failure line holds only the
 * kind and the user id: an SMTP error message can quote the recipient address, so it is never logged.
 */
export function createMailService(transport: MailTransport, logger: Logger): MailService {
  return {
    async send(message: MailMessage): Promise<void> {
      try {
        await transport.send(message);
      } catch {
        logger.warn('mail_send_failed', { kind: message.kind, userId: message.userId });
      }
    },
  };
}

export function createMailTransport(
  config: Config,
  logger: Logger,
  outbox: OutboxStore,
): MailTransport {
  const { mail } = config;
  if (mail.transport === 'smtp') return createSmtpTransport(mail.smtp, mail.from);
  return createOutboxTransport(outbox, logger, undefined, config.nodeEnv === 'development');
}
