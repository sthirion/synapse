import type { Config } from '../config.js';
import type { Database } from '../db/database.js';
import type { Logger } from '../logger.js';
import type { MailService } from '../mail/types.js';
import {
  APPROVE_REQUEST_TYPE,
  createMailCallbacks,
  VERIFICATION_LIFETIME_SECONDS,
  verifyPasswordNfkc,
} from './auth.js';
import type { EmailLinks } from './auth-routes.js';
import {
  createPendingLinks,
  isEmailTaken,
  isEmailVerified,
  passwordHashFor,
  readLinkToken,
  signLinkToken,
} from './email-links.js';
import type { EmailSendLimiter } from './limits.js';

export function createEmailLinks(
  config: Config,
  db: Database,
  mail: MailService,
  logger: Logger,
  emailSendLimiter?: EmailSendLimiter,
): EmailLinks {
  const pending = createPendingLinks(db);
  const callbacks = createMailCallbacks(config, mail, logger, emailSendLimiter, pending);
  return {
    read: (token) => readLinkToken(token, config.authSecret),
    isPending: (token) => pending.has(token),
    consume: (token) => pending.remove(token),
    isVerified: (email) => isEmailVerified(db, email),
    async passwordMatches(email, password) {
      const hash = passwordHashFor(db, email);
      return hash !== undefined && verifyPasswordNfkc({ hash, password });
    },
    isEmailTaken: (email, exceptUserId) => isEmailTaken(db, email, exceptUserId),
    sendApprovalForTaken(user, newEmail, request) {
      const token = signLinkToken(
        {
          email: user.email.toLowerCase(),
          updateTo: newEmail.toLowerCase(),
          requestType: APPROVE_REQUEST_TYPE,
          userId: user.id,
          exp: Math.floor(Date.now() / 1000) + VERIFICATION_LIFETIME_SECONDS,
        },
        config.authSecret,
      );
      return callbacks.sendChangeEmailConfirmation(
        { user: { id: user.id, email: user.email, name: user.displayName }, newEmail, token },
        request,
      );
    },
  };
}
