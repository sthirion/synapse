# Product decisions

Decisions that shape the features and stories. Newest first. Dates in UTC.

## 2026-12-22: Accounts and sign-in

- **Library:** better-auth with the Drizzle adapter on SQLite. Hosts sign in with email and password
  and must verify their email. The password hash lives in `auth_identities`, not on `users`, so
  Google and Microsoft sign-in can add identities later. The auth tables are `users`,
  `auth_sessions`, `auth_identities`, `auth_verifications` and `auth_rate_limits` (see the draft
  schema below).
- **Password rules (NIST SP 800-63B):** 15 to 128 code points after NFKC normalisation; refused when
  on the bundled common-password list or when it equals a context word (the product name, or words
  from the email or display name); checked against the Have I Been Pwned range API, which fails open
  (an outage never blocks a sign-up) and sends only a 5-character hash prefix; no composition rules.
- **Change email:** two links. An approve link goes to the current address, then a verify link goes
  to the new address; the email changes only after both.
- **MFA:** later, not in the first release.

## 2026-12-18: Stack follows Pantry Pal

- Same patterns as Pantry Pal: Hono on `@hono/node-server`, Drizzle ORM with drizzle-kit migrations,
  better-sqlite3, Zod, React 19 + Vite, react-router, TanStack Query, plain CSS theme files, Vitest,
  Playwright, GitHub Actions CI.
- Node: develop on 24, support 22 and 24 (CI runs both). The server runs Node 22 and is upgraded to
  24 in early 2027.
- Internationalisation from the start: i18next, every UI string in translation files, English first.
- Node workspace layout, not .NET-style names: `apps/server` (`@synapse/server`), `apps/web`
  (`@synapse/web`), `packages/shared` (`@synapse/shared`), `e2e` (`@synapse/e2e`).
- Deployment is not part of the platform foundation; it comes once a feature is worth deploying.

## 2026-12-18: Product scope and model

- **Product:** synapse is an interactive presentation app. Hosts build presentations and run them
  live; the audience joins from a phone with a code and answers. Quizzes are the first activity
  type, not the only one.
- **Mixed presentations:** a presentation is an ordered list of slides, and each slide has a type
  (quiz question, poll, word cloud, and so on). One session can mix types. A new activity type adds
  a slide type (shared Zod schemas for its config and response payload, a scoring or aggregation
  module, and its UI), not a new database table or session flow.
- **Hosts have accounts, the audience does not:** hosts sign up with email and password and verify
  their email. Google and Microsoft sign-in come later. Participants join a session with a code and
  a nickname only, and belong to that session, not to an account.
- **Workspaces:** every user has a personal workspace. Organizations can create a shared workspace
  and invite members with roles (owner, admin, editor, viewer).
- **Sessions snapshot their content:** starting a session copies the presentation, so editing it
  later never changes a running session or its results.
- **Storage:** SQLite behind a repository layer; slide config and response payload stored as JSON
  validated per slide type. Live session state is held in memory while it runs and every response
  is persisted.

### First release

1. Accounts and sign-in
2. Workspaces and members
3. Presentation editor and library
4. Live session engine (join code, QR code and link, lobby, reconnect, presenter controls,
   presenter / audience / big-screen views)
5. Quiz slides (time-based scoring, leaderboard, podium)
6. Poll slides

### Later

Word cloud, open-ended, scales and NPS, ranking, audience Q&A, content slides, more slide types,
results history and export, self-paced mode, branding, AI-assisted creation. Out of scope for now:
recurring check-ins, third-party integrations, plans and billing.

### Draft schema

```text
users            id, email, display_name, email_verified, image, created_at, updated_at
auth_sessions    id, user_id, token, expires_at, ip_address, user_agent, created_at, updated_at
                 (sessions of signed-in hosts, not the live presentation `sessions` below)
auth_identities  id, user_id, provider_id, account_id, password (hash), token and scope columns,
                 created_at, updated_at (credential identity only for now)
auth_verifications  id, identifier, value, expires_at, created_at, updated_at
                 (one-time tokens: verify email, reset password, change email)
auth_rate_limits    id, key, count, last_request (request counters per key)
workspaces       id, name, kind (personal|organization), created_at
memberships      workspace_id, user_id, role
invitations      workspace_id, email, role, token_hash, expires_at
presentations    id, workspace_id, created_by, title, settings JSON, theme_id?, created_at, updated_at, archived_at
slides           id, presentation_id, position, type, config JSON, config_version
sessions         id, presentation_id, workspace_id, host_user_id, join_code, mode (live|self_paced),
                 status, content_snapshot JSON, started_at, ended_at
participants     id, session_id, nickname, reconnect_token_hash, joined_at
responses        id, session_id, slide_id, participant_id, payload JSON, score?, submitted_at
```

## Repository

- Public repo `sthirion/synapse`; stories and bugs are GitHub Issues there.
- Never name or describe a competitor product in committed files, issues, PRs or commit messages.
  Competitor research lives in the gitignored `.private/` folder.
