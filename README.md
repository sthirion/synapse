# synapse

Interactive presentations: a host presents slides live, and the audience joins from a phone with a code
and a nickname, without an account. synapse is an early-stage open source project.

Live sessions are built: the join code, link and QR code, the lobby, the host's presenter view and phone
remote, the big screen (also on a venue PC through a display link), and reconnecting after a dropped
connection or a server restart. The engine can take answers and show results, but the only slide type so
far is `content`; quiz and poll slides are not built yet.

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
`MAIL_TRANSPORT=smtp`. The server accepts state-changing `/api` requests and live (`/socket.io`)
connections only from `PUBLIC_ORIGIN` (`http://localhost:3300` in `.env.example`) and builds the mail
links from it, so the browser must open the app at that origin. Choose one setup:

- **Production-like run (works with the `.env.example` defaults):** `npm run build`, then
  `npm start -w apps/server`, and open `http://localhost:3300`.
- **`npm run dev`:** the Vite web app listens on `http://localhost:5173` and proxies `/api` and
  `/socket.io` (with WebSocket upgrades, for live sessions) to the server. Set
  `PUBLIC_ORIGIN=http://localhost:5173` in `.env` before starting, then open that URL.

Then:

1. Sign up with any address, for example `ada@example.com`.
2. Open the verification link. Find it in the server log (printed when `NODE_ENV=development`, the
   `.env.example` default) or at `GET /api/dev/outbox?to=ada@example.com` on the server
   (`http://localhost:3300` by default), which lists the captured mail of that address. The link
   signs you in.

The outbox route exists only where the outbox transport runs, never in production.

## Scripts

| Script            | What it does                                                |
| ----------------- | ----------------------------------------------------------- |
| `npm run dev`     | Runs the `dev` script of every workspace that defines one   |
| `npm run build`   | Builds every workspace that defines a `build` script        |
| `npm run lint`    | ESLint, then `prettier --check .`                           |
| `npm run format`  | Formats the repository with Prettier                        |
| `npm run audit`   | `npm audit --omit=dev --audit-level=high`                   |
| `npm start`       | Runs the `start` script of every workspace that defines one |
| `npm run release` | Prepares a new version; see [Releases](#releases)           |

## Releases

All packages share one `MAJOR.MINOR.PATCH` version ([Semantic Versioning](https://semver.org/)). CI fails
when a `package.json`, an `@synapse/shared` pin or `package-lock.json` differs, or when
[CHANGELOG.md](CHANGELOG.md) has no entry for the version. Add a line under `## Unreleased` with each
change that users or operators notice.

To release:

1. Start a branch from an up-to-date `main` with a clean working tree.
2. Run `npm run release -- <major|minor|patch>`. It raises the version everywhere and moves the unreleased
   lines to a dated changelog entry. It commits, tags and pushes nothing.
3. Commit the changes, open a pull request and merge it.

On the merge, `.github/workflows/release.yml` creates the tag `v<version>` on the merge commit and a
GitHub release with the changelog entry as its text. A merge that keeps the version publishes nothing. If
a run stops part way, re-run it: it creates only what is missing and never moves a tag.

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

- `checks (22)` and `checks (24)`: version check, install, lint, build, unit, integration and frontend
  tests, and the dependency audit on Node.js 22 and 24.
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
decision, and the live rules in the
[Live session engine](.github/memorybank/decisions.md#2026-12-25-live-session-engine) decision.
`packages/shared/src/slides/content.ts` and `apps/web/src/slides/content/` are the example to follow.

1. Define the type in `packages/shared/src/slides/<type>.ts` with `defineSlideType`:
   - `type` and `configVersion: 1`.
   - `draftConfig`: every field optional, maximum lengths in code points, no control characters
     (`cleanedTextSchema` does both for text).
   - `config`: the complete schema that marks a slide ready.
   - `defaultConfig()`: must pass `draftConfig`.
   - `response`: the audience answer schema, or `null`.
   - `live`: optional, how the type behaves in a live session; see [The live part](#the-live-part).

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
4. Add the live views in `apps/web/src/slides/<type>/` with `defineSlideLiveViews` and register them in
   `apps/web/src/slides/liveRegistry.ts`; see [Live views](#live-views). Every type needs them, with or
   without a `live` part.
5. Add every label and issue message to `apps/web/src/i18n/en.ts`. Show each issue next to one field:
   list the text fields in the module's `fields` (with their maximum lengths) and the message of each
   issue code in `issueMessages`.
6. In the `Preview` component in `apps/web/src/slides/<type>/`, render slide text as text (never as
   HTML) in both variants (Big screen and Phone), with no heading and no focusable element.
7. To change a config later, raise `configVersion` in `packages/shared/src/slides/<type>.ts` and add
   `migrateConfig(fromVersion, config)`; no database migration. A server start also uses it for the
   sessions still running, and skips a session whose slides do not pass `config` afterwards.
8. Add tests:
   - Shared unit tests in `packages/shared/src/slides/<type>.test.ts`: draft and ready boundaries,
     `defaultConfig`, migration. With a `live` part: what `audienceConfig` and `displayConfig` return in
     each phase, results that are the same for every order of answers, a changed and a removed answer,
     and `feedback`.
   - A server integration test (`*.spec.ts` under `apps/server/src/`) that adds and updates a slide of
     the type, and, for a type with answers, answers it in a live session.
   - Web unit tests (`*.test.tsx` under `apps/web/src/`): panel, preview, live views, pseudo-locale, axe.
   - An E2E journey in `e2e/` when the type adds a new interaction. A type with answers needs E2E tests
     of its answer states (open, answered, closed, results) and of the countdown, including an answer
     kept after a dropped connection and a server restart, and layout and contrast at 320 px.

### The live part

`live` is the optional member of `defineSlideType`, typed as `SlideLiveDefinition` in
`packages/shared/src/slides/live.ts`. Its members are pure functions and flags, with no I/O:

```typescript
interface SlideLiveDefinition<TConfig, TResponse, TResults, TFeedback> {
  acceptsResponses: boolean;
  allowAnswerChange: boolean;
  timeLimitMs?(config: TConfig): number | null;
  audienceConfig(config: TConfig, phase: Phase): unknown;
  displayConfig?(config: TConfig, phase: Phase): unknown;
  createAggregator?(config: TConfig): SlideAggregator<TResponse, TResults>;
  shareResultsWithAudience?: boolean;
  feedback?(config: TConfig, response: TResponse): TFeedback;
}
```

Without `live`, a type takes no answers, and phones and big screens get an empty config; only the host
gets the slide's config.

| Member                     | Meaning                                                                       |
| -------------------------- | ----------------------------------------------------------------------------- |
| `acceptsResponses`         | Whether the audience answers. `true` needs `response` and `createAggregator`  |
| `allowAnswerChange`        | Whether an answer may change while the phase is `open`                        |
| `timeLimitMs`              | The answer time in milliseconds; `null`, or no function, means no timer       |
| `audienceConfig`           | The config that phones get                                                    |
| `displayConfig`            | The config that big screens get; without it, the same as `audienceConfig`     |
| `createAggregator`         | Returns `add(participantId, response)`, `remove(participantId)`, `results()`  |
| `shareResultsWithAudience` | Phones also get the results, in phase `results`                               |
| `feedback`                 | A participant's own feedback on their answer, sent to them in phase `results` |

The phases (`Phase`) are `idle`, `open`, `closed` and `results`. The server fails at start when a type
with `acceptsResponses` lacks `response` or `createAggregator`.

- **No secrets in the config copies.** `audienceConfig` and `displayConfig` return a JSON object with only
  what that screen may show. Neither may reveal a correct answer before the phase is `results`.
- **Results are public early.** The presenter view and both big screens get `results()` while answers are
  still open, and it has no `phase` argument, so it must never reveal which answer is correct.
- **Results must not depend on the order of answers.** They are rebuilt from the stored answers, for
  example after a restart. `add` also replaces a changed answer, and `remove` must accept a participant
  it does not know. `results()` returns JSON.

### Live views

```typescript
// apps/web/src/slides/<type>/<type>LiveViews.ts
export const quizLiveViews = defineSlideLiveViews({
  type: 'quiz-choice',
  BigScreen: QuizBigScreen,
  Audience: QuizAudience,
  Presenter: QuizPresenter,
  title: (config) => (typeof config['question'] === 'string' ? config['question'] : ''),
});
```

The quiz names above are only an illustration. Add the module to the list passed to
`createSlideLiveViewRegistry` in `apps/web/src/slides/liveRegistry.ts`. The app fails at start when a
shared type has no live views.

| View        | Shown on                       | `config`                | Props                                                                             |
| ----------- | ------------------------------ | ----------------------- | --------------------------------------------------------------------------------- |
| `BigScreen` | Host's big screen and displays | `displayConfig` output  | `config`, `phase`, `results`, `image`, `imageRetry?`                              |
| `Audience`  | Phones                         | `audienceConfig` output | `config`, `phase`, `results`, `image`, `answer`, `respond`, `sending`, `feedback` |
| `Presenter` | Presenter view                 | The full config         | `config`, `phase`, `results`                                                      |

- `results` belongs to the current slide and is `null` when there are none; phones get it only in phase
  `results`.
- `image` is `{ url, width, height, alt, decorative }` or `null`. `imageRetry` grows when the connection
  returns, so that a failed image can be loaded again; only the big screens pass it. The presenter
  view draws the slide's image itself.
- `answer` is the participant's stored answer or `null`, `respond(payload)` sends one and resolves to the
  outcome, `sending` is true while it is under way, and `feedback` is `null` outside phase `results`.
- `title(config)` is optional: a short text for announcements and the remote's heading. It receives the
  audience copy on phones and the full config on the host's pages, so it must work with both.

The pages show the countdown, and the phone page shows "answers closed", "answer received" and answer
errors; the views do not.

## License

[MIT](LICENSE)
