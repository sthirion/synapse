export const en = {
  app: {
    name: 'Synapse',
  },
  layout: {
    skipToMain: 'Skip to main content',
  },
  theme: {
    system: 'Theme: System',
    light: 'Theme: Light',
    dark: 'Theme: Dark',
  },
  landing: {
    title: 'Synapse',
    heading: 'Interactive presentations, live',
    intro: 'Join a session from your phone with a code, or sign in to host your own.',
    join: 'Join a session',
    signIn: 'Sign in',
  },
  join: {
    title: 'Join a session - Synapse',
    heading: 'Join a session',
    codeLabel: 'Session code',
    codeError: 'Enter the 6-digit session code.',
    submit: 'Join',
  },
  header: {
    signIn: 'Sign in',
    account: 'Account',
    signOut: 'Sign out',
    signOutError: 'Could not sign you out. Try again.',
  },
  session: {
    loading: 'Loading...',
    error: 'We could not check your session.',
    retry: 'Try again',
  },
  password: {
    show: 'Show password',
    rule: 'Use 15 to 128 characters.',
    count_one: '{{count}} character',
    count_other: '{{count}} characters',
  },
  authErrors: {
    emailInvalid: 'Enter a valid email address.',
    emailTooLong: 'Email must be at most 254 characters.',
    nameRequired: 'Enter a display name.',
    nameTooLong: 'Display name must be at most 50 characters.',
    nameControl: 'Display name cannot contain control characters.',
    passwordRequired: 'Enter your password.',
    passwordInvalid: 'Enter a valid password.',
    passwordTooShort: 'Password must be at least 15 characters.',
    passwordTooLong: 'Password must be at most 128 characters.',
    passwordCommon:
      'This password is too common or too close to your name or email. Choose another.',
    passwordBreached: 'This password appeared in a data breach. Choose another.',
    passwordOther: 'Choose a different password.',
    checkDetails: 'Check your details and try again.',
    rateLimited: 'Too many attempts. Wait a minute and try again.',
    generic: 'Something went wrong. Try again.',
  },
  signUp: {
    title: 'Create an account - Synapse',
    heading: 'Create an account',
    emailLabel: 'Email',
    nameLabel: 'Display name',
    passwordLabel: 'Password',
    submit: 'Create account',
    submitting: 'Creating account...',
  },
  resend: {
    emailLabel: 'Email',
    submit: 'Send a new link',
    submitting: 'Sending...',
    sent: 'If this address needs verifying, we sent a new link.',
    rateLimited: 'Too many requests. Wait a minute and try again.',
  },
  checkEmail: {
    title: 'Check your email - Synapse',
    heading: 'Check your email',
    message: 'We sent you a verification link. It is valid for 24 hours.',
  },
  verifyEmail: {
    title: 'Verify your email - Synapse',
    verifyingHeading: 'Verify your email',
    verifying: 'Verifying...',
    expiredHeading: 'Verification link expired',
    expiredMessage: 'This link is older than 24 hours. Request a new one below.',
    invalidHeading: 'Verification link not valid',
    invalidMessage: 'This link was already used or is incomplete. Request a new one below.',
    signIn: 'Go to sign in',
  },
  signIn: {
    title: 'Sign in - Synapse',
    heading: 'Sign in',
    emailLabel: 'Email',
    passwordLabel: 'Password',
    submit: 'Sign in',
    submitting: 'Signing in...',
    createAccount: 'Create an account',
    invalidCredentials: 'Email or password is incorrect.',
    notVerified: 'Verify your email before signing in. We sent you a new link.',
    sendAnother: 'Send another link',
  },
  notFound: {
    title: 'Page not found - Synapse',
    heading: 'Page not found',
    message: 'We could not find that page.',
    goHome: 'Go to the home page',
  },
  error: {
    title: 'Something went wrong - Synapse',
    heading: 'Something went wrong',
    message: 'Something unexpected happened.',
    goHome: 'Go to the home page',
  },
};

type WidenLeaves<T> = { [Key in keyof T]: T[Key] extends string ? string : WidenLeaves<T[Key]> };

/** The shape every language file must have: the keys of `en`, each leaf a string. */
export type Translation = WidenLeaves<typeof en>;
