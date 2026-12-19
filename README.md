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

`npm run dev` and `npm start` start the server and web app once they exist (server core and web app shell
stories). Until then they run no workspace script and exit successfully without starting anything.

## Scripts

| Script           | What it does                                                |
| ---------------- | ----------------------------------------------------------- |
| `npm run dev`    | Runs the `dev` script of every workspace that defines one   |
| `npm run build`  | Builds every workspace that defines a `build` script        |
| `npm run lint`   | ESLint, then `prettier --check .`                           |
| `npm run format` | Formats the repository with Prettier                        |
| `npm run audit`  | `npm audit --omit=dev` at high severity                     |
| `npm start`      | Runs the `start` script of every workspace that defines one |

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
