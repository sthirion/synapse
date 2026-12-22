export const QUERY_KEYS = {
  me: ['me'],
  /** One key per dialog opening, so a check is never reused from an earlier opening. */
  deletionCheck: (opening: number) => ['deletion-check', opening] as const,
  workspaces: ['workspaces'],
  workspace: (id: string) => ['workspace', id] as const,
  members: (id: string) => ['members', id] as const,
  invitations: (id: string) => ['invitations', id] as const,
  invitation: (token: string) => ['invitation', token] as const,
} as const;
