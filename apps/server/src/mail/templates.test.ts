import { describe, expect, it } from 'vitest';
import { renderMail } from './templates.js';
import { MAIL_KINDS, type MailKind } from './types.js';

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
} satisfies Record<MailKind, unknown>;

const expectedLinks: Record<MailKind, string[]> = {
  'verify-email': [URL_ONE],
  'already-registered': [URL_ONE, URL_TWO],
  'reset-password': [URL_ONE],
  'change-email-approve': [URL_ONE],
  'change-email-verify': [URL_ONE],
  'account-deleted': [],
};

describe.each(MAIL_KINDS)('%s template', (kind) => {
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
