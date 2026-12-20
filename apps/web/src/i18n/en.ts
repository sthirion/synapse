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
  signIn: {
    title: 'Sign in - Synapse',
    heading: 'Sign in',
    unavailable: 'Signing in is not available yet.',
    backHome: 'Back to the home page',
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
