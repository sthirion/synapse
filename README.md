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

## License

[MIT](LICENSE)
