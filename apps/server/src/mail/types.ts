export const MAIL_KINDS = [
  'verify-email',
  'already-registered',
  'reset-password',
  'change-email-approve',
  'change-email-verify',
  'account-deleted',
  'workspace-invitation',
] as const;

export type MailKind = (typeof MAIL_KINDS)[number];

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  kind: MailKind;
  /** Only used for the failure log; never sent. */
  userId: string;
}

/** Delivers one message; may throw or reject. */
export interface MailTransport {
  send(message: MailMessage): Promise<void>;
}

/** Sends one message and never rejects: a failure is logged and swallowed. */
export interface MailService {
  send(message: MailMessage): Promise<void>;
}
