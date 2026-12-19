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

**Auth:** hosts sign in with email and password (library chosen in the accounts feature); the audience joins sessions with a code and nickname, no account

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
- **Dependency audit**: `npm audit --omit=dev` (the lockfile is repository-wide, so it runs once, never per stack).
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
- **E2E authentication**: `personas` (test users per role, see below) | `none` (the app has no sign-in; skip personas and auth helpers)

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

## Project Structure

Describe the folder layout so agents know where to place and find code.

```text
src/
├── MyApp/                    # Main API backend
├── MyApp.Frontend/           # Frontend application
├── MyApp.Tests/              # Unit tests
├── MyApp.IntegrationTests/   # Integration tests
└── MyApp.E2ETests/           # End-to-end tests
```

### Backend layout _(optional)_

```text
MyApp/
├── Services/            # Business logic
├── Models/              # Domain models and DTOs
├── Mappers/             # Object mappers
├── Controllers/         # API endpoints
└── Extensions/          # DI and middleware registration
```

### Frontend layout _(optional)_

```text
MyApp.Frontend/src/
├── components/          # UI components (atoms, molecules, organisms)
├── pages/               # Page-level components
├── hooks/               # Custom hooks
├── services/            # API clients
└── types/               # Type definitions
```

## Naming Conventions

- **Backend projects / namespaces**: _e.g._ PascalCase with dot notation (`MyApp.Services`)
- **Frontend variables / functions**: _e.g._ camelCase
- **Components / types**: _e.g._ PascalCase
- **Test files**: _e.g._ `{Subject}Tests.cs` / `{Subject}Test.java` / `{subject}.test.ts` (unit), `{Subject}.spec.ts` (E2E)
- **Branch naming**: `feature/{workItemId}-{short-description}` (kebab-case, 3–5 words)
- **Base branch**: `main`

## Authorization Model

Document your project's authorization rules so agents apply them consistently.

- _e.g._ Check authorization before data access, not just authentication.
- _e.g._ Return `403` for unauthorized resource access.
- _e.g._ Declare authorization policy per endpoint.

## Local Development

- **Startup command**: _e.g._ `dotnet run --project src/MyApp.AppHost` / `./mvnw spring-boot:run` / `npm run dev`
- **Frontend dev server**: _e.g._ `cd src/MyApp.Frontend && npm run dev`
- **Local auth**: _e.g._ test users / bypass mechanism
- **Local data**: _e.g._ in-memory store / emulator / seeded database
- **WireMock stubs root** (only if the project uses WireMock): _e.g._ `src/MyApp.AppHost/wiremocks/` (.NET Aspire) or `src/test/resources/wiremock/`

## Build & Test Commands

- **Build, lint, type-check, audit and format**: listed per stack under **Stack Details**: **Build**,
  **Build before tests** (`yes` when the test run does not compile the code; implementers run **Build**
  first only then), **Lint** (check only), **Type-check** (empty when **Build** already type-checks),
  **Dependency audit**, **Format** (changed files only). A stack that leaves a line empty has no such command.
- **Tests**: run through the test runner, never with a stack command:
  `node .github/scripts/test/test.mjs <suite> --scope created|related` with the suites `unit`, `integration`,
  `frontend`, `e2e` defined in `.github/scripts/test/suites/*.json` (edit those files to match your test
  projects). See `.github/skills/test-runner/SKILL.md`.
- **Fallback test commands** (only for a stack the runner has no suite for yet; delete the ones you do not use):
  - **Unit tests**: _e.g._ `./mvnw test` / `npm test`
  - **Integration tests**: _e.g._ `./mvnw verify` / `npm run test:integration`

Agents run only the tests they wrote or changed (`--scope created`); `@code-review` runs the impacted tests
(`--scope impacted`). The full suites run in your pipeline (through your own scripts, or `test.mjs <suite> --scope all`).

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

- **Default shell**: _e.g._ PowerShell (Windows) | zsh (macOS/Linux)
- Use the syntax matching your shell for all terminal commands.

## Project-Specific Conventions _(optional)_

Add any additional rules unique to your project that agents should always follow.
Consider putting detailed, file-scoped rules in a dedicated `*.instructions.md` file
under `.github/instructions/` with an `applyTo` glob, rather than listing them all here.

- _e.g._ All architectural decisions recorded in `.github/memorybank/`.
- _e.g._ Never commit secrets or environment-specific configuration values.
