# synapse

Interactive presentations: hosts run live quizzes and polls, and the audience joins from a phone with a
code. synapse is an early-stage open source project; this repository currently holds the workspace,
tooling and shared contract that later features build on.

## Prerequisites

- Node.js 22 (22.18 or later, which the lint toolchain needs) or 24 (`.nvmrc` pins 24 for development)
- npm (ships with Node.js)

## Getting started

```bash
npm ci
cp .env.example .env
npm run dev
```

`npm run dev` starts the server (watch mode) and the Vite web app. For a production-like run, `npm run build`
and then `npm start -w apps/server`, which serves the built client.

## Sign in locally

Local mail is not sent: outside production it is captured in an in-memory outbox, unless
`MAIL_TRANSPORT=smtp`. The server accepts state-changing `/api` requests only from `PUBLIC_ORIGIN`
(`http://localhost:3300` in `.env.example`) and builds the mail links from it, so the browser must open
the app at that origin. Choose one setup:

- **Production-like run (works with the `.env.example` defaults):** `npm run build`, then
  `npm start -w apps/server`, and open `http://localhost:3300`.
- **`npm run dev`:** the Vite web app listens on `http://localhost:5173` and proxies `/api` to the
  server. Set `PUBLIC_ORIGIN=http://localhost:5173` in `.env` before starting, then open that URL.

Then:

1. Sign up with any address, for example `ada@example.com`.
2. Open the verification link. Find it in the server log (printed when `NODE_ENV=development`, the
   `.env.example` default) or at `GET /api/dev/outbox?to=ada@example.com` on the server
   (`http://localhost:3300` by default), which lists the captured mail of that address. The link
   signs you in.

The outbox route exists only where the outbox transport runs, never in production.

## Scripts

| Script           | What it does                                                |
| ---------------- | ----------------------------------------------------------- |
| `npm run dev`    | Runs the `dev` script of every workspace that defines one   |
| `npm run build`  | Builds every workspace that defines a `build` script        |
| `npm run lint`   | ESLint, then `prettier --check .`                           |
| `npm run format` | Formats the repository with Prettier                        |
| `npm run audit`  | `npm audit --omit=dev --audit-level=high`                   |
| `npm start`      | Runs the `start` script of every workspace that defines one |

## Checks and CI

Run the same checks as CI from the repository root:

```bash
npm run lint
npm run build
node .github/scripts/test/test.mjs unit --scope all
node .github/scripts/test/test.mjs integration --scope all
node .github/scripts/test/test.mjs frontend --scope all
npm run audit
```

The end-to-end tests run against the built app. Install the Playwright browsers once (add `--with-deps`
on Linux), then build and run the suite:

```bash
npx playwright install chromium webkit
npm run build
node .github/scripts/test/test.mjs e2e --scope all
```

The end-to-end run keeps its database and uploaded images in a temporary folder (`E2E_DATA_DIR`, set in
`e2e/playwright.config.ts`) that is removed afterwards.

Before opening a pull request, repeat the end-to-end suite to catch flaky tests:
`node .github/scripts/test/test.mjs e2e --scope all --repeat 3`.

GitHub Actions (`.github/workflows/ci.yml`) runs on every pull request to `main` and every push to `main`.
Its job names are a stable contract for the branch ruleset's required checks, so do not rename them:

- `checks (22)` and `checks (24)`: install, lint, build, unit, integration and frontend tests, and the
  dependency audit on Node.js 22 and 24.
- `e2e`: the Playwright suite in Chromium and WebKit.

When `e2e` fails, the run uploads an `e2e-report` artifact (run log, results and traces, kept 7 days).
Passing runs upload nothing.

## Workspace layout

```text
apps/
├── server/        # @synapse/server: Hono API and static client server
└── web/           # @synapse/web: React client
packages/
└── shared/        # @synapse/shared: Zod contracts and slide-type registry
e2e/               # @synapse/e2e: Playwright end-to-end tests
```

Workspaces import each other by package name (`@synapse/shared`), never by relative path.

## Configuration

Runtime configuration comes from environment variables. `.env.example` lists every variable with its
default.

Uploaded images are stored under `DATA_DIR` (default `apps/server/data` outside production).
**Production requires `DATA_DIR` set to the persistent volume**; the server refuses to start without it.
A backup must include both the SQLite file (`DB_PATH`) and `DATA_DIR/images`.

## Adding a slide type

The contract and versioning rules are in the
[Presentation editor and library](.github/memorybank/decisions.md#2026-12-24-presentation-editor-and-library)
decision. `packages/shared/src/slides/content.ts` and `apps/web/src/slides/content/` are the example to
follow.

1. Define the type in `packages/shared/src/slides/<type>.ts` with `defineSlideType`:
   - `type` and `configVersion: 1`.
   - `draftConfig`: every field optional, maximum lengths in code points, no control characters
     (`cleanedTextSchema` does both for text).
   - `config`: the complete schema that marks a slide ready.
   - `defaultConfig()`: must pass `draftConfig`.
   - `response`: the audience answer schema, or `null`.

   An issue holds only a `path` and a `code` (for a custom Zod issue, the message is the code). Do not
   use the reserved top-level config names `notes`, `imageId`, `imageAlt` and `imageDecorative`. Put
   limits in named constants (`packages/shared/src/limits.ts`).

2. Add it to `slideTypeDefinitions` in `packages/shared/src/slides/definitions.ts` (`@synapse/shared`);
   its order is the add-slide menu order. The server registry (`apps/server/src/slides/registry.ts`)
   picks it up; no route, service or table changes.
3. Add the web module in `apps/web/src/slides/<type>/` with
   `defineSlideEditor({ type, labelKey, icon, EditorPanel, Preview })` and register it in
   `apps/web/src/slides/registry.ts`. The app fails at start when a shared type has no module.
   `EditorPanel` reports changes as text values (`onChange(name, value)`).
4. Add every label and issue message to `apps/web/src/i18n/en.ts`. Show each issue next to one field:
   list the text fields in the module's `fields` (with their maximum lengths) and the message of each
   issue code in `issueMessages`.
5. In the `Preview` component in `apps/web/src/slides/<type>/`, render slide text as text (never as
   HTML) in both variants (Big screen and Phone), with no heading and no focusable element.
6. To change a config later, raise `configVersion` in `packages/shared/src/slides/<type>.ts` and add
   `migrateConfig(fromVersion, config)`; no database migration.
7. Add tests:
   - Shared unit tests in `packages/shared/src/slides/<type>.test.ts`: draft and ready boundaries,
     `defaultConfig`, migration.
   - A server integration test (`*.spec.ts` under `apps/server/src/`) that adds and updates a slide of
     the type.
   - Web unit tests (`*.test.tsx` under `apps/web/src/`): panel, preview, pseudo-locale, axe.
   - An E2E journey in `e2e/` when the type adds a new interaction.

## License

[MIT](LICENSE)
