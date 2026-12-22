import type { Logger } from '../logger.js';
import type { MailMessage, MailService } from './types.js';

/**
 * Starts a send and returns at once: an awaited send would delay the answer (and, for the auth
 * library, show whether an address is known). A failure is logged with the kind and user id only.
 */
export function sendWithoutWaiting(mail: MailService, logger: Logger, message: MailMessage): void {
  const failed = (): void => {
    logger.warn('mail_send_failed', { kind: message.kind, userId: message.userId });
  };
  try {
    mail.send(message).catch(failed);
  } catch {
    failed();
  }
}
