import type { AssignableRole } from '@synapse/shared';
import type { Logger } from '../logger.js';
import { sendWithoutWaiting } from '../mail/send-without-waiting.js';
import { renderMail } from '../mail/templates.js';
import type { MailService } from '../mail/types.js';

export const INVITE_PAGE_PATH = '/invite';

export interface InvitationMail {
  to: string;
  /** The inviter's id: only used for the failure log, never sent. */
  inviterId: string;
  inviterName: string;
  workspaceName: string;
  role: AssignableRole;
  token: string;
  expiresAt: Date;
}

/** Sends the invitation mail after the write has committed; never waits for the transport. */
export interface InvitationMailer {
  send(invitation: InvitationMail): void;
}

export function createInvitationMailer(
  mail: MailService,
  logger: Logger,
  publicOrigin: string,
): InvitationMailer {
  return {
    send(invitation) {
      const rendered = renderMail('en', 'workspace-invitation', {
        inviterName: invitation.inviterName,
        workspaceName: invitation.workspaceName,
        role: invitation.role,
        url: `${publicOrigin}${INVITE_PAGE_PATH}/${invitation.token}`,
        expiresAt: invitation.expiresAt,
      });
      sendWithoutWaiting(mail, logger, {
        to: invitation.to,
        kind: 'workspace-invitation',
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
        userId: invitation.inviterId,
      });
    },
  };
}
