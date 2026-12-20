import nodemailer from 'nodemailer';
import type { SmtpConfig } from '../config.js';
import type { MailMessage, MailTransport } from './types.js';

export interface SmtpTransportOptions {
  host: string;
  port: number;
  secure: boolean;
  requireTLS?: true;
  auth: { user: string; pass: string };
}

export interface SmtpSender {
  sendMail(message: {
    from: string;
    to: string;
    subject: string;
    text: string;
    html: string;
  }): Promise<unknown>;
}

export type CreateSmtpSender = (options: SmtpTransportOptions) => SmtpSender;

const defaultCreateSender: CreateSmtpSender = (options) => nodemailer.createTransport(options);

/** Builds the nodemailer options. Without implicit TLS, STARTTLS is required so credentials never travel in clear text. */
export function buildSmtpOptions(smtp: SmtpConfig): SmtpTransportOptions {
  return {
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    ...(smtp.secure ? {} : { requireTLS: true as const }),
    auth: { user: smtp.user, pass: smtp.password },
  };
}

export function createSmtpTransport(
  smtp: SmtpConfig,
  from: string,
  createSender: CreateSmtpSender = defaultCreateSender,
): MailTransport {
  const sender = createSender(buildSmtpOptions(smtp));
  return {
    async send(message: MailMessage): Promise<void> {
      await sender.sendMail({
        from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
      });
    },
  };
}
