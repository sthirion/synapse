import { describe, expect, it } from 'vitest';
import { createLogger } from '../logger.js';
import type { MailMessage, MailService } from '../mail/types.js';
import { createInvitationMailer } from './invitation-mailer.js';

const ORIGIN = 'http://localhost:3300';
const TOKEN = 'q1w2e3r4t5y6u7i8o9p0a1s2d3f4g5h6j7k8l9z0x1c';

function setup(send: MailService['send'] = () => Promise.resolve()) {
  const sent: MailMessage[] = [];
  const lines: string[] = [];
  const mail: MailService = {
    send: (message) => {
      sent.push(message);
      return send(message);
    },
  };
  const logger = createLogger({ level: 'debug', write: (line) => lines.push(line) });
  return { sent, lines, mailer: createInvitationMailer(mail, logger, ORIGIN) };
}

const invitation = {
  to: 'ada@example.com',
  inviterId: 'inviter-1',
  inviterName: 'Grace',
  workspaceName: 'Training team',
  role: 'editor' as const,
  token: TOKEN,
  expiresAt: new Date('2026-12-29T10:00:00Z'),
};

describe('createInvitationMailer', () => {
  it('sends a workspace-invitation message to the address with the inviter id as userId', () => {
    const { mailer, sent } = setup();

    mailer.send(invitation);

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      to: 'ada@example.com',
      kind: 'workspace-invitation',
      userId: 'inviter-1',
      subject: "You're invited to join Training team on synapse",
    });
  });

  it('has the invite page link with the token as its only link', () => {
    const { mailer, sent } = setup();

    mailer.send(invitation);

    const link = `${ORIGIN}/invite/${TOKEN}`;
    const urls = (sent[0]?.text ?? '').match(/https?:\/\/\S+/g);
    expect(urls).toEqual([link]);
    expect(sent[0]?.html.match(/href="/g)).toHaveLength(1);
    expect(sent[0]?.html).toContain(`href="${link}"`);
  });

  it('returns at once for a transport that never resolves', () => {
    const { mailer } = setup(() => new Promise<void>(() => undefined));

    expect(mailer.send(invitation)).toBeUndefined();
  });

  it('logs mail_send_failed with the kind and the inviter id only when the send rejects', async () => {
    const { mailer, lines } = setup(() => Promise.reject(new Error('boom ada@example.com')));

    mailer.send(invitation);
    await new Promise((resolve) => setImmediate(resolve));

    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
    expect(entry).toMatchObject({ msg: 'mail_send_failed', kind: 'workspace-invitation' });
    expect(entry['userId']).toBe('inviter-1');
    expect(lines[0]).not.toContain('ada@example.com');
    expect(lines[0]).not.toContain(TOKEN);
  });
});
