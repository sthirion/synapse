import { describe, expect, it } from 'vitest';
import { formatExpiryDate, renderMail } from './templates.js';
import { MAIL_KINDS, type MailKind } from './types.js';

type NamedKind = Exclude<MailKind, 'workspace-invitation'>;
const NAMED_KINDS = MAIL_KINDS.filter((kind): kind is NamedKind => kind !== 'workspace-invitation');

const URL_ONE = 'http://localhost:3300/api/auth/verify-email?token=abc&callbackURL=/verify-email';
const URL_TWO = 'http://localhost:3300/reset-password?token=xyz';

const rendered = {
  'verify-email': renderMail('en', 'verify-email', { displayName: 'Ada', url: URL_ONE }),
  'already-registered': renderMail('en', 'already-registered', {
    displayName: 'Ada',
    signInUrl: URL_ONE,
    resetUrl: URL_TWO,
  }),
  'reset-password': renderMail('en', 'reset-password', { displayName: 'Ada', url: URL_ONE }),
  'change-email-approve': renderMail('en', 'change-email-approve', {
    displayName: 'Ada',
    url: URL_ONE,
  }),
  'change-email-verify': renderMail('en', 'change-email-verify', {
    displayName: 'Ada',
    url: URL_ONE,
  }),
  'account-deleted': renderMail('en', 'account-deleted', { displayName: 'Ada' }),
} satisfies Record<NamedKind, unknown>;

const expectedLinks: Record<NamedKind, string[]> = {
  'verify-email': [URL_ONE],
  'already-registered': [URL_ONE, URL_TWO],
  'reset-password': [URL_ONE],
  'change-email-approve': [URL_ONE],
  'change-email-verify': [URL_ONE],
  'account-deleted': [],
};

describe.each(NAMED_KINDS)('%s template', (kind) => {
  const mail = rendered[kind];

  it('returns the links in order', () => {
    expect(mail.links).toEqual(expectedLinks[kind]);
  });

  it('has a non-empty subject, text and html', () => {
    expect([mail.subject, mail.text, mail.html].every((part) => part.length > 0)).toBe(true);
  });

  it('keeps the display name out of the subject', () => {
    expect(mail.subject).not.toContain('Ada');
  });

  it('greets the display name in text and html', () => {
    expect([mail.text, mail.html].every((part) => part.includes('Hi Ada,'))).toBe(true);
  });

  it('puts each link on its own line in text', () => {
    const lines = mail.text.split('\n');
    expect(expectedLinks[kind].every((link) => lines.includes(link))).toBe(true);
  });

  it('renders each link as an anchor in html', () => {
    const escaped = (link: string): string => link.replaceAll('&', '&amp;');
    expect(
      expectedLinks[kind].every((link) => mail.html.includes(`<a href="${escaped(link)}">`)),
    ).toBe(true);
  });
});

describe('renderMail escaping', () => {
  const mail = renderMail('en', 'verify-email', {
    displayName: '<b>Ada</b> & "x"',
    url: URL_ONE,
  });

  it('escapes the display name in html', () => {
    expect(mail.html).toContain('Hi &lt;b&gt;Ada&lt;/b&gt; &amp; &quot;x&quot;,');
  });

  it('leaves no raw tag from the display name in html', () => {
    expect(mail.html).not.toContain('<b>');
  });

  it('keeps the display name unchanged in text', () => {
    expect(mail.text).toContain('Hi <b>Ada</b> & "x",');
  });

  it('escapes an ampersand in a link href', () => {
    expect(mail.html).toContain('token=abc&amp;callbackURL=/verify-email');
  });

  it('escapes a single quote', () => {
    const quoted = renderMail('en', 'account-deleted', { displayName: "O'Neil" });
    expect(quoted.html).toContain('Hi O&#39;Neil,');
  });
});

describe('workspace-invitation template', () => {
  const url = 'http://localhost:3300/invite/abc';
  const data = {
    inviterName: 'Grace',
    workspaceName: 'Training team',
    role: 'editor',
    url,
    expiresAt: new Date('2026-12-29T10:00:00Z'),
  };
  const mail = renderMail('en', 'workspace-invitation', data);

  it('is one of the mail kinds', () => {
    expect(MAIL_KINDS).toContain('workspace-invitation');
  });

  it('puts the workspace name in the subject', () => {
    expect(mail.subject).toBe("You're invited to join Training team on synapse");
  });

  it('names the inviter, the workspace and the role in text and html', () => {
    for (const part of [mail.text, mail.html]) {
      expect(part).toContain('Grace');
      expect(part).toContain('Training team');
      expect(part).toContain('editor');
    }
  });

  it('states the expiry date in UTC', () => {
    expect(mail.text).toContain('29 December 2026');
    expect(mail.html).toContain('29 December 2026');
  });

  it('formats the date in UTC near midnight', () => {
    expect(formatExpiryDate(new Date('2026-12-29T23:59:59Z'))).toBe('29 December 2026');
    expect(formatExpiryDate(new Date('2027-01-01T00:00:00Z'))).toBe('1 January 2027');
  });

  it('has the url as its only link', () => {
    expect(mail.links).toEqual([url]);
    expect(mail.html.match(/href="/g)).toHaveLength(1);
  });

  it('greets without a name', () => {
    expect(mail.text.startsWith('Hi,\n')).toBe(true);
    expect(mail.html).toContain('<p>Hi,</p>');
  });

  it('escapes html values and leaves text unchanged', () => {
    const escaped = renderMail('en', 'workspace-invitation', {
      ...data,
      inviterName: '<script>',
      workspaceName: '<script>',
    });

    expect(escaped.html).toContain('&lt;script&gt;');
    expect(escaped.html).not.toContain('<script>');
    expect(escaped.text).toContain('<script>');
  });
});
