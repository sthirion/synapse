import { describe, expect, it, vi } from 'vitest';
import type { SmtpConfig } from '../config.js';
import {
  buildSmtpOptions,
  createSmtpTransport,
  type SmtpSender,
  type SmtpTransportOptions,
} from './smtp-transport.js';

const smtp: SmtpConfig = {
  host: 'smtp.example.com',
  port: 587,
  secure: false,
  user: 'user-7f3a',
  password: 'pw-9c1e',
};

describe('buildSmtpOptions', () => {
  it('requires STARTTLS when secure is false', () => {
    expect(buildSmtpOptions(smtp)).toEqual({
      host: 'smtp.example.com',
      port: 587,
      secure: false,
      requireTLS: true,
      auth: { user: 'user-7f3a', pass: 'pw-9c1e' },
    });
  });

  it('uses implicit TLS when secure is true', () => {
    expect(buildSmtpOptions({ ...smtp, port: 465, secure: true })).toEqual({
      host: 'smtp.example.com',
      port: 465,
      secure: true,
      auth: { user: 'user-7f3a', pass: 'pw-9c1e' },
    });
  });
});

describe('createSmtpTransport', () => {
  const message = {
    to: 'ada@example.com',
    subject: 'Subject',
    text: 'Text',
    html: '<p>Text</p>',
    kind: 'reset-password' as const,
    userId: 'u1',
  };

  it('passes the options and the message to nodemailer', async () => {
    const sendMail = vi.fn<SmtpSender['sendMail']>().mockResolvedValue({});
    const createSender = vi.fn<(options: SmtpTransportOptions) => SmtpSender>(() => ({ sendMail }));
    await createSmtpTransport(smtp, 'Synapse <no-reply@example.com>', createSender).send(message);
    expect(createSender).toHaveBeenCalledWith(buildSmtpOptions(smtp));
    expect(sendMail).toHaveBeenCalledWith({
      from: 'Synapse <no-reply@example.com>',
      to: 'ada@example.com',
      subject: 'Subject',
      text: 'Text',
      html: '<p>Text</p>',
    });
  });

  it('rejects when nodemailer fails', async () => {
    const sendMail = vi.fn<SmtpSender['sendMail']>().mockRejectedValue(new Error('550'));
    const transport = createSmtpTransport(smtp, 'a@example.com', () => ({ sendMail }));
    await expect(transport.send(message)).rejects.toThrow('550');
  });
});
