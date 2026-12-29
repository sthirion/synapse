import type { MailKind } from './types.js';

export type MailLocale = 'en';

export interface TemplateDataByKind {
  /** No name: the address is not proven yet, and the name is whatever the sender typed. */
  'verify-email': { url: string };
  'already-registered': { displayName: string; signInUrl: string; resetUrl: string };
  'reset-password': { displayName: string; url: string };
  'change-email-approve': { displayName: string; url: string; newEmail: string };
  'change-email-verify': { displayName: string; url: string };
  'account-deleted': { displayName: string };
  'workspace-invitation': {
    inviterName: string;
    workspaceName: string;
    role: string;
    url: string;
    expiresAt: Date;
  };
}

/** The kinds that greet a registered user by name; the invitee of an invitation may have no account. */
type NamedMailKind = Exclude<MailKind, 'workspace-invitation'>;

export interface RenderedMail {
  subject: string;
  text: string;
  html: string;
  /** The links in the body, in order. */
  links: string[];
}

interface KindStrings {
  /**
   * Fixed per kind: it never holds personal data. The one exception is `workspace-invitation`,
   * whose subject names the workspace and is built in `renderInvitation`.
   */
  subject: string;
  intro: string;
  /** One label per link, in link order. */
  linkLabels: readonly string[];
  outro: string;
}

interface LocaleStrings {
  greeting: (displayName: string) => string;
  anonymousGreeting: string;
  newAddress: (email: string) => string;
  kinds: Record<NamedMailKind, KindStrings>;
}

const LOCALES: Record<MailLocale, LocaleStrings> = {
  en: {
    greeting: (displayName) => `Hi ${displayName},`,
    anonymousGreeting: 'Hi,',
    newAddress: (email) => `New address: ${email}`,
    kinds: {
      'verify-email': {
        subject: 'Confirm your email address',
        intro: 'Confirm your email address to finish setting up your account.',
        linkLabels: ['Confirm your email address'],
        outro: 'If you did not create an account, you can ignore this message.',
      },
      'already-registered': {
        subject: 'You already have an account',
        intro: 'Someone tried to sign up with this email address, but an account already exists.',
        linkLabels: ['Sign in', 'Reset your password'],
        outro: 'If this was not you, you can ignore this message.',
      },
      'reset-password': {
        subject: 'Reset your password',
        intro: 'Use this link to choose a new password.',
        linkLabels: ['Reset your password'],
        outro: 'If you did not ask for this, you can ignore this message.',
      },
      'change-email-approve': {
        subject: 'Approve your email address change',
        intro: 'A request was made to change the email address of your account. Approve it here.',
        linkLabels: ['Approve the change'],
        outro: 'If you did not ask for this, do not open the link and change your password.',
      },
      'change-email-verify': {
        subject: 'Confirm your new email address',
        intro: 'Confirm this address to finish changing the email address of your account.',
        linkLabels: ['Confirm your new email address'],
        outro: 'If you did not ask for this, you can ignore this message.',
      },
      'account-deleted': {
        subject: 'Your account was deleted',
        intro: 'Your account and its data were deleted.',
        linkLabels: [],
        outro: 'If you did not do this, contact the person who runs this service.',
      },
    },
  },
};

/** The data keys holding the links of each kind, in link order. */
const LINK_KEYS: Record<NamedMailKind, readonly string[]> = {
  'verify-email': ['url'],
  'already-registered': ['signInUrl', 'resetUrl'],
  'reset-password': ['url'],
  'change-email-approve': ['url'],
  'change-email-verify': ['url'],
  'account-deleted': [],
};

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character] ?? character);
}

interface MailParts {
  subject: string;
  greeting: string;
  intro: string;
  links: string[];
  linkLabels: readonly string[];
  outro: string;
}

function assemble({ subject, greeting, intro, links, linkLabels, outro }: MailParts): RenderedMail {
  const textParts = [greeting, intro];
  const htmlParts = [`<p>${escapeHtml(greeting)}</p>`, `<p>${escapeHtml(intro)}</p>`];
  links.forEach((link, index) => {
    const label = linkLabels[index] ?? '';
    textParts.push(`${label}:\n${link}`);
    htmlParts.push(`<p><a href="${escapeHtml(link)}">${escapeHtml(label)}</a></p>`);
  });
  textParts.push(outro);
  htmlParts.push(`<p>${escapeHtml(outro)}</p>`);

  return {
    subject,
    text: `${textParts.join('\n\n')}\n`,
    html: htmlParts.join('\n'),
    links,
  };
}

/** `29 December 2026`: English, UTC, no time of day. */
export function formatExpiryDate(date: Date): string {
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * The invitee may have no account, so the greeting has no name; the subject and intro name the
 * workspace, the inviter, the role and the expiry date (none of them the invitee's personal data).
 */
function renderInvitation(data: TemplateDataByKind['workspace-invitation']): RenderedMail {
  return assemble({
    subject: `You're invited to join ${data.workspaceName} on synapse`,
    greeting: 'Hi,',
    intro:
      `${data.inviterName} invited you to join the workspace ${data.workspaceName} as ${data.role}. ` +
      `The invitation expires on ${formatExpiryDate(data.expiresAt)}.`,
    links: [data.url],
    linkLabels: ['Open the invitation'],
    outro: 'If you were not expecting this invitation, you can ignore this message.',
  });
}

export function renderMail<K extends MailKind>(
  locale: MailLocale,
  kind: K,
  data: TemplateDataByKind[K],
): RenderedMail {
  if (kind === 'workspace-invitation') {
    return renderInvitation(data as TemplateDataByKind['workspace-invitation']);
  }
  const named = kind as NamedMailKind;
  const namedData = data as TemplateDataByKind[NamedMailKind];
  const strings = LOCALES[locale];
  const kindStrings = strings.kinds[named];
  const values: Record<string, string> = { ...namedData };
  const intro =
    'newEmail' in namedData
      ? `${kindStrings.intro} ${strings.newAddress(namedData.newEmail)}`
      : kindStrings.intro;
  return assemble({
    subject: kindStrings.subject,
    greeting:
      'displayName' in namedData
        ? strings.greeting(namedData.displayName)
        : strings.anonymousGreeting,
    intro,
    links: LINK_KEYS[named].map((key) => values[key] ?? ''),
    linkLabels: kindStrings.linkLabels,
    outro: kindStrings.outro,
  });
}
