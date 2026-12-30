# Project Configuration

> **This file holds all project-specific configuration for the ADLC framework.**
> Agents read this file at startup to learn your tech stack, project structure, naming
> conventions, and tooling. The generic agents, instructions, and skills stay unchanged —
> you customize your project here.
>
> Replace every value below with your project's specifics. Sections marked _(optional)_
> can be removed if they don't apply.

---

## Project Identity

- **Project name**: `synapse`
- **Description**: Interactive presentations: hosts run live quizzes and polls, the audience joins from a phone with a code.
- **Repository**: `https://github.com/sthirion/synapse`

## Technology Stack

**Backend:** Node.js 22 and 24 / TypeScript / Hono (`@hono/node-server`) / Drizzle ORM / better-sqlite3 (SQLite) / Zod

**Frontend:** React 19+ / TypeScript 5+ / Vite / react-router / TanStack Query / i18next / plain CSS theme files

**Testing:** Vitest (server unit and integration, frontend) / Playwright with axe-core (E2E)

**Auth:** hosts sign in with email and password through better-auth; the audience joins sessions with a code and nickname, no account

**DevOps:** GitHub Actions CI (Node 22 and 24); hosted on the shared Hetzner VPS with `hetzner-deploy`

## Ticket Tracker

- **Tracker**: GitHub Issues

> Tracker settings (org/project/area, labels, field keys) live in
> `.github/scripts/tracker/tracker.config.json` — it is user-owned and never overwritten by
> `create-adlc`. Fill it in, then validate with `node .github/scripts/tracker/tracker.mjs auth-check`.
>
> For human/LLM context that doesn't belong in that machine config (suite descriptions,
> backlog URLs, team conventions), copy `.github/memorybank/project-info.template.md` to
> `project-info.md` and fill it in.

## Source Control

- **SCM**: GitHub
- **Organization / Owner**: `sthirion`
- **Repository**: `synapse`

> Source control can be a different vendor than your ticket tracker (e.g. GitHub repos with
> Azure DevOps work items) — PR creation, review, and pipeline-status tools come from the
> `--scm` module, independent of `--tracker`.

## Stack Details

> Filled automatically by `create-adlc` from each selected module's `configFragment`.
> Safe to edit by hand after generation.

### Node.js (all Node stacks)

- **Node version**: from `.nvmrc` and the `engines` field of `package.json`; do not run `node -v` to find it.
- **Dependency audit**: `npm run audit` (`npm audit --omit=dev --audit-level=high`; the lockfile is repository-wide, so it runs once, never per stack).
- **Format**: `npx prettier --write <changed files>` (Prettier). Make the `lint` script also run `prettier --check .`, so the review gate catches unformatted files.

### Backend — Node.js / TypeScript

- **Test runner**: `node .github/scripts/test/test.mjs unit|integration --scope created|impacted` (suites in `.github/scripts/test/suites/`; unit tests are `*.test.ts`, integration tests `*.spec.ts`). Requires `vitest` in the project, plus `@vitest/coverage-v8` for coverage. If one package holds several Vitest projects, give each suite its own `config`.
- **Build**: `npm run build`. **Build before tests**: `yes` (the test run does not compile the code).
- **Lint**: `npm run lint`. **Type-check**: none when `build` is `tsc`; otherwise `npm run typecheck`.
- **Dependency audit** and **Format**: see **Node.js (all Node stacks)**.
- **Mutation test command** (StrykerJS, opt-in — see Mutation Testing): `npx stryker run --incremental --mutate "<changed source files, comma-separated>"`. Requires `@stryker-mutator/core` plus the runner plugin for your test framework as dev dependencies.
- **Source path**: `apps/server`

### Frontend — React

- **Test runner**: `node .github/scripts/test/test.mjs frontend --scope created` (implementers) or `--scope impacted` (`@code-review`) (suite in `.github/scripts/test/suites/frontend.json`). Requires `vitest` in the frontend project, plus `@vitest/coverage-v8` for coverage.
- **Build**: `npm run build`. **Build before tests**: `yes` (the test run does not compile the code).
- **Lint**: `npm run lint`. **Type-check**: none when `build` runs `tsc` (the Vite default `tsc -b && vite build`); otherwise `npm run typecheck`.
- **Dependency audit** and **Format**: see **Node.js (all Node stacks)**.
- **Mutation test command** (StrykerJS, opt-in — see Mutation Testing): `npx stryker run --incremental --mutate "<changed source files, comma-separated>"`. Requires `@stryker-mutator/core` plus the runner plugin for your test framework as dev dependencies.
- **Source path**: `apps/web`

### Testing — Playwright (E2E)

- **Test runner**: `node .github/scripts/test/test.mjs e2e --scope created --repeat 3` (suite in `.github/scripts/test/suites/e2e.json`; set `playwrightProject` there to pick a browser project). E2E coverage is not measured.
- **Build** and **Build before tests**: none (Playwright compiles the specs itself).
- **Lint**: `npm run lint` in the E2E project, when it has one. **Type-check**: none.
- **Dependency audit** and **Format**: see **Node.js (all Node stacks)**.
- **Source path**: `e2e`
- **E2E authentication**: no personas. A host helper in `e2e/helpers/` signs up a host with a unique
  email, verifies the email through the dev outbox (`e2e/helpers/outbox.ts` reads
  `GET /api/dev/outbox?to=<email>`) and returns the email, display name and password together with a
  browser context that is signed in.
- **E2E live sessions**: participants and displays need no account; each is a browser context of its own.
  `e2e/support/live.ts` starts a session (`hostSession`, `startSessionByApi`), joins it (`joinByApi`,
  `joinThroughUi`) and waits for command acks (`watchCommandAcks`); `e2e/support/bigscreen.ts` and
  `e2e/support/phone.ts` hold the big-screen and phone checks. Contexts and API joins send their own client
  IP (`clientIpHeaders` in `e2e/helpers/identity.ts`), so tests do not share the join limit. The
  `desktop-webkit` and `phone-chromium` projects run only the specs listed in their `testMatch` in
  `e2e/playwright.config.ts`.

### Ticket Tracker — GitHub Issues

- Fill in `.github/scripts/tracker/tracker.config.json` (bug/story labels). Owner/repo are derived
  from the git remote automatically. Validate with `node .github/scripts/tracker/tracker.mjs auth-check`.
- Detailed human/LLM tracker reference (labels, milestones, issue-type mapping): copy
  `.github/memorybank/project-info.template.md` to `project-info.md` and fill it in.
- GitHub Issues has no test-plan concept — test-tracking agents fall back to labels/milestones
  for organizing test work; see the tracker skill for conventions.

### Source Control — GitHub

- Fill in **Owner / Organization** and **Repository** in the Source Control section above.
- PR creation, reviews, and workflow-run status use the GitHub MCP tools.
- **Merge bypass** (`/story --auto` only): `admin` (merge your own green PR without the required approval;
  Sven is the only reviewer of this repository).

## Project Structure

npm workspaces. Workspaces import each other by package name (`@synapse/shared`), never by relative path.
Unit tests sit next to their source.

```text
apps/
├── server/       # @synapse/server: Hono API, SQLite, static client serving
└── web/          # @synapse/web: React client
packages/
└── shared/       # @synapse/shared: Zod contracts and slide-type registry
e2e/              # @synapse/e2e: Playwright tests
```

### Backend layout

```text
apps/server/src/
├── routes/              # HTTP handlers: parse input, map results to HTTP
├── services/            # Business logic
├── repositories/        # The only code that touches the database
├── middleware/          # Request id, logging, origin check
├── live/                # Live sessions: host and join routes, Socket.IO `/live`, runtime, limits, restore
├── slides/              # Server slide-type registry
└── db/                  # Database open, migrations, Drizzle schema
packages/shared/src/
├── api-error.ts         # ApiError, ApiErrorCode, ApiErrorDetail
├── health.ts            # HealthResponse
├── live/                # Live contract: HTTP and socket schemas, role views, join code, nickname
└── slides/              # Slide types and registry (defineSlideType, createSlideRegistry)
```

### Frontend layout

```text
apps/web/src/
├── components/          # Shared UI components
├── pages/               # Page-level components
├── hooks/               # Custom hooks
├── services/            # API client
├── i18n/                # Typed translations
├── slides/              # Slide editor modules and live views, with their registries
└── styles/              # Plain CSS theme and global files
```

## Naming Conventions

- **Packages**: `@synapse/server`, `@synapse/web`, `@synapse/shared`, `@synapse/e2e`
- **Variables / functions**: camelCase
- **Components / types / schemas**: PascalCase; a Zod schema and its inferred type share one name
- **Source files**: kebab-case for modules (`api-error.ts`), PascalCase for React components
- **Test files**: `{subject}.test.ts(x)` next to the source (unit); `{subject}.spec.ts` for server integration tests and E2E
- **Branch naming**: `feature/{workItemId}-{short-description}` (kebab-case, 3–5 words)
- **Base branch**: `main`

## Authorization Model

- Protected routes use the `requireUser` middleware: without a valid session it answers
  `401 unauthenticated`, with one it sets `c.var.user` (and `c.var.session`) for the handler.
- Authorization failures return `403`.
- A non-member asking for a workspace gets `404 workspace_not_found`, the same answer as for an
  unknown id, so ids cannot be probed.
- Every route under `/api/workspaces/:workspaceId` is registered on the workspace sub-router through its
  registration hook and declares exactly one action with `requireWorkspace(action)`. The guard reads the
  membership on every request; nothing about roles is stored in the session.
- Order of checks: origin (state-changing methods), `401 unauthenticated`, `404 workspace_not_found`
  (non-member, unknown or malformed id), `403 forbidden` (member whose role lacks the action), body
  `400 validation_failed`, then the route's own rules.
- `can(role, action, kind)` from `@synapse/shared` is the only permission source, on the server and in the
  web (`useWorkspace().can()`). Code never compares role strings.
- Rules `can()` does not express stay in the service: the leave route is guarded by `workspace.view`, and
  the service answers `409 owner_cannot_leave` for the owner and `403 forbidden` for a personal workspace.
  The owner's membership cannot be changed (`403 cannot_modify_owner`) and a caller cannot change their
  own (`409 cannot_modify_self`).
- The public invitation routes (`/api/invitations/...`) are the only workspace routes outside the guard.
  The token is the credential, and accept also requires the session's verified email to match.
- Later features declare `content.edit` or `session.run` (or `workspace.view` for reads) on their workspace
  routes. Audience session routes are not workspace routes.
- Live sessions: starting, reading, ending and creating a display link are workspace routes with
  `session.run`; all but starting also require the caller to be the host (`403 forbidden`). Listing the
  active sessions needs `workspace.view`.
- Sign-up (`POST /api/auth/sign-up/email`) needs no account. With `SIGNUP_CODE` set, the credential is that
  code or a pending invitation for the same address (`403 sign_up_code_invalid` otherwise), with a per-IP
  limit on refused codes. `GET /api/sign-up-options` is public and says only whether a code is needed.
- The public live routes (`GET /api/live/codes/:code`, `POST /api/live/join`, `POST /api/live/display`) need
  no account: the join code or display token is the credential, with a per-IP limit on failed tries.
- The Socket.IO namespace `/live` accepts only `PUBLIC_ORIGIN` and authenticates each connection by role:
  host (sign-in session, host of the session, `session.run`), participant (`synapse_p_<sessionId>` cookie) or
  display (`synapse_d_<sessionId>` cookie). Host commands and participant answers check the rights again.
- `GET /api/live/sessions/:sessionId/images/:imageId` serves a session's image to an active participant, the
  current display link or the host.

## Security Review

- **Mode**: `auto`
- **Sensitive paths**: `apps/server/src/auth/**`, `apps/server/src/mail/**`, `apps/server/src/workspaces/**`, `apps/server/src/middleware.ts`, `apps/server/src/config.ts`, `apps/server/src/live/origin.ts`, `packages/shared/src/auth/**`, `apps/web/src/services/auth.ts`, `apps/web/src/components/RequireAuth.tsx`, `apps/web/src/components/RedirectIfSignedIn.tsx`, `apps/web/src/components/PasswordField.tsx`, `apps/web/src/components/*Section.tsx`, `apps/web/src/pages/SignInPage.tsx`, `apps/web/src/pages/SignUpPage.tsx`, `apps/web/src/pages/ResetPasswordPage.tsx`, `apps/web/src/pages/ForgotPasswordPage.tsx`, `apps/web/src/pages/VerifyEmailPage.tsx`, `apps/web/src/pages/ConfirmEmailChangePage.tsx`, `apps/web/src/services/emailLink.ts`, `apps/web/src/pages/AccountPage.tsx`, `apps/web/src/pages/CheckEmailPage.tsx`
- **Label**: `security`

## Local Development

- **Setup**: `npm ci`, then copy `.env.example` to `.env` (ignored by git).
- **Startup command**: `npm run dev`. It runs the `dev` script of each workspace that defines one: the
  server (watch mode, `apps/server`) and the Vite web app (`apps/web`).
- **Production-like run**: `npm run build`, then `npm start -w apps/server`, which serves the built client.
- **Local auth**: sign up in the web app, then open the verification link, which signs the host in.
  The app must be opened at `PUBLIC_ORIGIN` (`originCheck` and better-auth `trustedOrigins` reject any
  other origin with `403 origin_rejected`, and mail links are built from it). With `.env.example`
  (`http://localhost:3300`) use the production-like run; with `npm run dev` the Vite app is on
  `http://localhost:5173`, so set `PUBLIC_ORIGIN=http://localhost:5173` in `.env`. Outside production,
  unless `MAIL_TRANSPORT=smtp`, the mail goes to an in-memory outbox, not to a real mailbox: read the
  link from the dev log (printed only with `NODE_ENV=development`, the `.env.example` default) or from
  `GET /api/dev/outbox?to=<email>` on the server (for example `to=ada@example.com`).
- **Sign-up code**: `SIGNUP_CODE` is optional (12 to 100 characters, no padding); leave it empty locally for
  open sign-up.
- **Local data**: SQLite file at `apps/server/data/synapse.db` (gitignored); override with `DB_PATH`.
  Uploaded images go under `DATA_DIR/images` (default `apps/server/data`, gitignored; `DATA_DIR` is
  required in production).

## Build & Test Commands

- **Build**: `npm run build`. **Build before tests**: yes (the test runner does not compile the code).
- **Lint**: `npm run lint` (ESLint, then `prettier --check .`). **Type-check**: none, the build runs `tsc`.
- **Dependency audit**: `npm run audit` (`npm audit --omit=dev --audit-level=high`).
- **Format**: `npx prettier --write <changed files>`.
- **Tests**: run through the test runner, never with a stack command:
  `node .github/scripts/test/test.mjs <suite> --scope created|impacted` with the suites `unit`,
  `integration`, `frontend` and `e2e`, defined in `.github/scripts/test/suites/*.json`.
  See `.claude/skills/test-runner/SKILL.md`.
- **E2E prerequisite**: the Playwright browsers, installed once with `npx playwright install chromium webkit`
  (add `--with-deps` on Linux). The E2E suite needs a built app (`npm run build`).
- **Full suites (humans and CI)**: `node .github/scripts/test/test.mjs <suite> --scope all` for each suite.
  Before a pull request, run `node .github/scripts/test/test.mjs e2e --scope all --repeat 3`. CI runs the
  E2E suite once, without `--repeat`.

Agents run only the tests they wrote or changed (`--scope created`); `@code-review` runs the impacted tests
(`--scope impacted`). The full suites run in CI and by the human before the pull request.

Test and coverage output folders (e.g. `TestResults/`, `coverage/`, `test-results/`) are build
artifacts: add them to `.gitignore`. `@pr-create` stops and reports any that show up as untracked.

## Mutation Testing

- **Enabled**: no

Opt-in. Set to `yes` once the mutation tool for your stack is installed (see the **Mutation test
command** in the stack sections above). When enabled, `@code-backend` / `@code-frontend` run it on
the changed production code after their unit tests pass, kill surviving mutants, and report the
rest; `@test-review` judges the survivors. Add the tool's output folders (e.g. `StrykerOutput/`,
`.stryker-tmp/`, `reports/mutation/`, `target/pit-reports/`) to `.gitignore`.

## Terminal & Shell

- **Default shell**: PowerShell on Windows for local development. CI steps run in bash on `ubuntu-latest`.
- Give commands in a form that works in both: plain `npm` and `node` invocations, with no shell-specific
  chaining or redirection.

## Project-Specific Conventions _(optional)_

Add any additional rules unique to your project that agents should always follow.
Consider putting detailed, file-scoped rules in a dedicated `*.instructions.md` file
under `.github/instructions/` with an `applyTo` glob, rather than listing them all here.

- _e.g._ All architectural decisions recorded in `.github/memorybank/`.
- _e.g._ Never commit secrets or environment-specific configuration values.
