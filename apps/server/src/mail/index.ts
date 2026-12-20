export { createMailService, createMailTransport } from './mail-service.js';
export { createOutboxStore, createOutboxTransport } from './outbox-transport.js';
export type { OutboxMessage, OutboxStore } from './outbox-transport.js';
export { createSmtpTransport } from './smtp-transport.js';
export { renderMail } from './templates.js';
export type { MailLocale, RenderedMail, TemplateDataByKind } from './templates.js';
export { MAIL_KINDS } from './types.js';
export type { MailKind, MailMessage, MailService, MailTransport } from './types.js';
