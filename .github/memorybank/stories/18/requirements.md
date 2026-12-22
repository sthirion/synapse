# Requirements: 18 — End-to-end auth journeys and docs

- **Story**: [#18](https://github.com/sthirion/synapse/issues/18), scope `[test]`, effort M
- **Mode**: Approved AC mode (`/story start --auto`). The acceptance criteria below are copied verbatim
  from `context.md` (refinement marker `ac-sha256=9048e4d9…`). Scenarios, matrix and assumptions are
  derived against `main` at `61fb903` (includes #19 to #24: workspaces, invitations, workspace pages).
- **Kind**: E2E journeys, E2E helpers, Playwright web server configuration and docs. No application
  code is expected to change; an application bug found by a journey is reported, not fixed here.
- **Predecessors** (all closed): #10 to #17. **Related**: #25 (workspace E2E journeys and docs; it also
  edits the Authorization Model of `project-config.md`, see ASSUMPTION-9).

Restatement: add Playwright journeys that drive every auth flow through the real server and the dev
outbox, with per-test unique emails and client IPs, extend axe coverage to every auth page state at
320 and 1280 px in explicit Light and Dark, keep the whole suite stable under `--repeat 3`, and bring
`decisions.md`, `project-config.md` and `README.md` up to date (keep `.env.example` as it is).

## Acceptance Criteria (approved, verbatim)

### AC-1: E2E server runs with outbox mail and no HIBP

- Given the Playwright web server, when it starts, then its environment sets `NODE_ENV=test`,
  `MAIL_TRANSPORT=outbox`, `HIBP_ENABLED=false` and `PUBLIC_ORIGIN` equal to the test `baseURL`, and these
  values win over any developer `.env`.
- Given that server, when a test calls `GET /api/dev/outbox?to=<email>`, then it answers `200` with
  `{ "messages": [...] }`.
- Negative: given a developer `.env` with `MAIL_TRANSPORT=smtp` or `HIBP_ENABLED=true`, when the suite
  starts, then the E2E server still uses the outbox and makes no HIBP call. CI has no `.env`, so no
  automated test covers this. It is verified by config review: the four variables are set in
  `webServer.env`, Playwright merges that over `process.env`, and `--env-file-if-exists`
  (`apps/server/package.json`) never overrides a variable already set. It is also checked once by hand: a
  local run with a sample `.env` holding `MAIL_TRANSPORT=smtp` and `HIBP_ENABLED=true` passes. The PR
  description records that manual run.
- Negative: given every existing spec (smoke, journeys, accessibility, account, theme, layout, csp), when the
  suite runs with the new configuration, then they all still pass.

### AC-2: Outbox and host helpers

- Given a test, when it needs an address, then a helper returns an email unique to that test and run (for
  example `e2e-<random>@example.com`), so no two tests or repeats share an account.
- Given an address and a mail kind (`verify-email`, `reset-password`, `change-email-approve`,
  `change-email-verify`, `account-deleted`), when the outbox helper is called, then it polls
  `GET /api/dev/outbox?to=<email>` until a message of that kind arrives and returns the latest message's
  first link (or the message itself for `account-deleted`, which has no link).
- Negative: given no message of that kind arrives within the helper's timeout (at most 10 s), when the
  helper gives up, then the test fails with a message naming the kind, not a generic timeout.
- Given a test that needs a signed-in host, when it calls the host helper, then the helper signs up a
  unique host, verifies the email through the outbox link and returns the email, display name and password
  with the browser context signed in. Later features reuse this helper.
- Given each test's browser context and API request context, when they send requests, then they carry an
  `X-Forwarded-For` client IP that is unique per test **and per repeat**, a valid IPv4 address built from
  random bytes (for example `10.x.y.z`), so per-IP rate limits never couple tests. The runner uses
  Playwright `--repeat-each` (`.github/scripts/test/runners/playwright.mjs`), so all repeats share one
  server and the rate limits stored in its database. An IP derived from the test title would therefore
  collide across repeats.
- Negative: given a second browser context for the same host (AC-6), when it is created, then it gets its
  own random IP as well.
- Given the outbox keeps at most 100 messages across all addresses, with the oldest dropped first
  (`OUTBOX_CAPACITY`), when the whole suite runs three times on one server, then the mail stays within
  the budget below (about 19 messages per repeat, about 57 for `--repeat 3`). Each helper polls right after
  the action that sends the mail, so a message is read long before it could be dropped.

| Source | Mails per repeat |
| --- | --- |
| AC-3 sign-up journey, desktop and phone (1 verify each) | 2 |
| AC-3 unverified negative (sign-up verify + sign-in verify) | 2 |
| AC-3 wrong password (host helper) | 1 |
| AC-4 forgot-password, including the reused-link and unknown-email checks in the same test (host + reset) | 2 |
| AC-5 display name (host helper, two tests) | 2 |
| AC-6 password, success and wrong current (host helper each) | 2 |
| AC-7 email change (host + approve + verify) and altered-link negative (host + approve) | 5 |
| AC-8 delete, success (host + account-deleted) and wrong password (host) | 3 |
| AC-9 accessibility states (mocked responses, unknown email for forgot-password) | 0 |
| **Total** | **19** |

- Negative: given a new spec that would push the budget above 30 messages per repeat, when it is added,
  then it uses the host helper or a mocked response instead of more UI sign-ups.

### AC-3: Sign-up, verify, sign-out and sign-in journey

- Given a signed-out visitor, when they sign up at `/signup` with a unique email, a display name and a
  15-character-or-longer password, then they land on `/signup/check-email`.
- Given the verification link from the outbox, when the visitor opens it, then they land on the app signed
  in: the header shows their display name and `/account` shows their email.
- Given the signed-in host, when they choose Sign out in the header menu, then the header shows "Sign in",
  and opening `/account` redirects to `/signin?next=%2Faccount`.
- Given the signed-out host, when they sign in at `/signin?next=%2Faccount` with the same email and
  password, then they land on `/account` signed in.
- Negative: given a host who signed up but did not verify, when they sign in, then the sign-in page shows
  the email-not-verified message with a resend action, they stay signed out, and the sign-in itself sends
  a second `verify-email` message to their outbox (`sendOnSignIn: true`). The test waits for 2
  `verify-email` messages without clicking Resend. The per-email send limit (3 per hour) leaves room for
  one more mail at most, so the test never clicks Resend as well.
- Negative: given a verified host, when they sign in with a wrong password, then the sign-in page shows the
  invalid-credentials error and they stay on `/signin`.

### AC-4: Forgot-password journey

- Given a verified, signed-out host, when they submit their email at `/forgot-password`, then the page
  shows the "if an account exists, we sent a link" message and a `reset-password` message reaches their
  outbox.
- Given the reset link, when the host opens it and sets a new valid password, then they can sign in with
  the new password.
- Negative: given the password was reset, when the host signs in with the old password, then the
  invalid-credentials error shows.
- Negative: given a reset link that was already used, when the host opens it again, then the reset page
  shows the invalid-link state with "Request a new link".
- Negative: given an email with no account, when it is submitted at `/forgot-password`, then the page shows
  the same message as for a known email and no message reaches that address's outbox.

### AC-5: Change display name

- Given a signed-in host on `/account`, when they save a new display name, then the header shows the new
  name, and it is still shown after a reload.
- Negative: given an empty (or whitespace-only) display name, when they save, then the field shows an
  error and the header keeps the old name.

### AC-6: Change password signs out the other session

- Given the same host signed in in two browser contexts A and B, when A changes the password (correct
  current password, valid new password), then A stays signed in on `/account`, and B's next load of
  `/account` redirects to `/signin?next=%2Faccount`.
- Given the change, when the host signs in with the new password, then sign-in succeeds; with the old
  password the invalid-credentials error shows.
- Negative: given a wrong current password, when A submits, then the current-password field shows the
  invalid-current-password error and B stays signed in.

### AC-7: Change email through both links

- Given a signed-in host, when they request a change to a new unique email on `/account`, then a
  `change-email-approve` message reaches the current address's outbox.
- Given the approve link, when the host opens it, then `/account` shows the "Change approved" status and a
  `change-email-verify` message reaches the new address's outbox.
- Given the verify link, when the host opens it, then `/account` shows the "email changed" status and the
  new email.
- Given the change, when the host signs out and signs in with the new email, then sign-in succeeds; with
  the old email the invalid-credentials error shows.
- Negative: given an approve link whose token was altered, when the host opens it, then `/account` shows
  the invalid-link alert and the email is unchanged.

### AC-8: Delete account

- Given a signed-in host, when they open Delete account and confirm with a wrong password, then the dialog
  shows the invalid-current-password error and the account still exists (the host stays signed in).
- Given the correct password, when the host confirms, then they are signed out, `/` shows the deletion
  confirmation, and an `account-deleted` message reaches their outbox.
- Negative: given the deleted account, when someone signs in with its email and password, then the
  invalid-credentials error shows.

### AC-9: Accessibility of every auth page

- Given each page and state in the table below, in the explicit Light and explicit Dark themes, at
  320 x 568 px and 1280 x 800 px, when axe-core runs with the WCAG 2.2 AA tags (the existing
  `blockingAxeRules` helper), then there are no serious or critical violations.

| Page / state | How it is reached |
| --- | --- |
| `/signin` empty | direct |
| `/signin` with the invalid-credentials error; with the email-not-verified message | mocked `POST /api/auth/sign-in/email` answer (`401 invalid_credentials`, `403 email_not_verified`) via `page.route`, as the existing mocked specs do; no mail |
| `/signup` empty; with field errors after an invalid submit | client validation |
| `/signup/check-email` | direct |
| `/verify-email?error=TOKEN_EXPIRED`, `/verify-email?error=INVALID_TOKEN` | direct |
| `/forgot-password` empty; after submit | real server with an unknown email (same answer, no mail) |
| `/reset-password` form, invalid link, missing token | direct |
| `/account` default; each link result (`email=approved`, `email=changed`, `error=TOKEN_EXPIRED`, `error=INVALID_TOKEN`); delete dialog open | the existing `/api/me` mock; no mail |
| Signed-in header with the user menu open | the existing `/api/me` mock; no mail |

- Combinations already covered by existing specs count; the story adds only the missing ones (mainly
  320 px and the server-error and signed-in-menu states) and does not duplicate tests.
- Negative: given the existing broken fixture (unnamed button, `user-scalable=no`), when the same checks
  run, then they still report `button-name` and the zoom problem.

### AC-10: Stable under repetition

- Given the full E2E suite, when `node .github/scripts/test/test.mjs e2e --scope all --repeat 3` runs with
  the configured parallel workers, then every test passes in all three repeats.
- The new specs use no `page.waitForTimeout`, no fixed sleeps, no shared accounts and no test order
  dependency; every wait is a Playwright auto-wait or `expect.poll`.
- Negative: given the new specs and helpers, when they are reviewed, then no spec hard-codes an email
  address or a client IP; every email and `X-Forwarded-For` value comes from the AC-2 helpers. The only
  fixed addresses allowed are in mocked responses that never reach the server.

### AC-11: Docs describe auth and local sign-in

- Given `.env.example`, when a developer reads it, then it lists `MAIL_TRANSPORT`, `MAIL_FROM`,
  `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, `AUTH_SECRET` and `HIBP_ENABLED`
  without real values, each with a one-line comment (already true on `main`; keep it true).
- Given `.github/memorybank/decisions.md`, when a developer reads it, then it has a dated accounts entry,
  and the draft schema shows: the password hash in `auth_identities` (not on `users`); the tables `users`,
  `auth_sessions`, `auth_identities`, `auth_verifications`, `auth_rate_limits`; the NIST password rules
  (15 to 128 code points after NFKC, common-password list, context words, HIBP range check that fails
  open, no composition rules); the change-email flow (approve link to the current address, then verify
  link to the new one); MFA later.
- Given `.github/project-config.md`, when a developer reads it, then: the Auth line names better-auth;
  Local Development explains local sign-in (sign up, then open the link from the dev log or
  `GET /api/dev/outbox?to=<email>`); E2E authentication describes the host helper of AC-2 instead of
  "none"; the Authorization Model states that protected routes use `requireUser` (`401 unauthenticated`
  without a session, `c.var.user` set with one) and that authorization failures return `403`.
- Given `README.md`, when a developer reads it, then it has a short "Sign in locally" note pointing to the
  dev outbox.
- Negative: given the docs, when they are reviewed, then they contain no secret, real SMTP credential or
  real email address.

## Codebase Findings (main at 61fb903)

### F1: E2E infrastructure against AC-1, AC-2 and AC-10

| Item | Current state | Consequence for this story |
| --- | --- | --- |
| `e2e/playwright.config.ts` `webServer.env` | Sets only `PORT` and `DB_PATH` (fresh temp DB per run). `NODE_ENV` therefore defaults to `development`, `PUBLIC_ORIGIN` to `http://localhost:3300` | Add `NODE_ENV=test`, `MAIL_TRANSPORT=outbox`, `HIBP_ENABLED=false`, `PUBLIC_ORIGIN=${baseURL}` (`http://127.0.0.1:<port>`, accepted by `parsePublicOrigin`). Without `PUBLIC_ORIGIN` the app's `originCheck` rejects every browser `POST` with `403 origin_rejected` and mail links point at port 3300, so no journey can pass today |
| Env precedence | `npm start -w apps/server` runs `node --env-file-if-exists=../../.env`; Node keeps a variable already in the environment; Playwright merges `webServer.env` over `process.env` | AC-1 negative holds by construction; the `.env` SMTP block is ignored because `loadMailConfig` returns early for `outbox` |
| `NODE_ENV=test` effects | `hibpEnabled` defaults to false; outbox transport stops logging links (`logLinks` only in `development`); `useSecureCookies` false (http is fine); better-auth `isTest()` skips its own origin check (the app's `originCheck` still applies); rate limiting stays on (`rateLimit.enabled: true` explicitly) | Per-IP limits are live in E2E, so AC-2's unique IPs are required |
| `GET /api/dev/outbox` | Registered when transport is `outbox` and `NODE_ENV !== production`. Answers `{ messages: [{ kind, subject, text, links, sentAt }] }`, oldest first, for one address (normalised lower-case); `400 validation_failed` without exactly one valid `to` | Outbox helper reads `links[0]` of the newest message of the kind. `to` is **not** in the message (only the five fields) |
| `OUTBOX_CAPACITY` | 100, one in-memory ring across all addresses, oldest dropped first; mail is sent "without waiting", so a message appears shortly **after** the HTTP answer | Helpers must poll (`expect.poll`), never read once |
| Mail kinds | `verify-email`, `reset-password`, `change-email-approve`, `change-email-verify`, `account-deleted`, `already-registered`, invitation mail | Matches AC-2; `account-deleted` has no link |
| Client IP rule | `AUTH_IP_ADDRESS_OPTIONS = { ipAddressHeaders: ['x-forwarded-for'] }`, shared by the better-auth limiter and the invitation limiter (`getIP`). No `trustedProxies`: only a **single-value**, valid IPv4/IPv6 header is used; a list or an invalid value falls back to `127.0.0.1` under `NODE_ENV=test` | Each context sends exactly one random valid IPv4 (for example `10.a.b.c`); never a comma list, never IPv6 (IPv6 is bucketed per /64) |
| Per-IP rules (per 60 s) | sign-in 5, sign-up 3, send-verification-email 3, request-password-reset 3, reset-password 5, change-email 3, change-password 5, delete-user 5; default 100 per 10 s | With one IP per test no journey comes near a limit |
| Per-email limits | `EmailSendLimiter` (3 per hour) counts only `send-verification-email`, `request-password-reset` and change-email mails; `SignInThrottle` locks after 10 wrong passwords | Unique emails per test keep both out of the way |
| `--repeat-each` | `playwright.mjs` adds `--repeat-each=N --retries=0`; all repeats share one server, one DB and one outbox | IP and email must come from random bytes, not from the test title |
| Projects | `desktop-chromium` runs every spec (Desktop Chrome: 1280 x 720); `phone-chromium` only `journeys.spec.ts` and `smoke.spec.ts` (320 x 568); `desktop-webkit` only `account.spec.ts` and `smoke.spec.ts` | Where new tests live decides how often they run and how much mail they send (see F4) |
| Existing helpers | `e2e/support/` holds `accessibility.ts`, `pages.ts`, `theme.ts`, `layout.ts`, `console.ts`. There is no `e2e/helpers/` folder, no outbox, email, IP or host helper. The `/api/me` mock is the private `signInAsAda` in `account.spec.ts` (also mocks `/api/me/deletion-check` and `/api/workspaces`) | AC-2 helpers are new (story names `e2e/helpers/outbox.ts`). Sharing the `/api/me` mock needs it moved to `e2e/support/` |
| Suite timeout | `.github/scripts/test/suites/e2e.json` `timeoutSeconds: 900` | About 60 new axe tests and 12 journeys, times 3, add run time; see Discovered Requirements |

### F2: Current app behaviour against the AC wording

| AC wording | Current behaviour | Reading used |
| --- | --- | --- |
| AC-3 "they land on the app signed in" after the verify link | Link goes through `GET /api/auth/verify-email` (auto sign-in) to `/verify-email`, which confirms `/api/me` and navigates to `safeNextPath(null)` = `DEFAULT_DESTINATION` `/w`, which redirects to `/w/<personalWorkspaceId>` (personal workspace created at sign-up) | Assert signed in by the header user-menu button with the display name, then open `/account` and assert the email. Do not assert a fixed URL other than "not `/signin`" (ASSUMPTION-1) |
| AC-3 "the header shows their display name" | Signed-in header has the workspace switcher button (label: current workspace name or "Workspaces") **then** the user-menu button (display name) | Locate the user-menu button by the display name inside `banner`; do not rely on button position |
| AC-3 Sign out "in the header menu" | `UserMenu` disclosure: button (display name) opens a panel with "Account" and "Sign out"; sign-out navigates to `/` | Open the user menu, choose Sign out, assert the banner "Sign in" link |
| AC-3 / AC-6 "lands on `/account`" with `next=%2Faccount` | `SignInPage` navigates to `safeNextPath(next)` | No conflict |
| AC-8 delete journey | The dialog loads `GET /api/me/deletion-check` on every opening; "Delete my account" stays disabled until the check answers with `blocking: []`. A fresh host owns only the personal workspace, listed as deleted with the account | Wait for the confirm button to be enabled (Playwright click auto-waits); no conflict. On success the app navigates to `/` with `state.accountDeleted` and the landing page shows the confirmation |
| AC-9 "Signed-in header with the user menu open", `/account` states | Any page with the mocked session must also mock `/api/me/deletion-check` and `/api/workspaces`, or the unmocked call answers `401` and ends the mocked session (comment in `account.spec.ts`) | Reuse the full `signInAsAda` mock set |
| AC-9 320 px header | `account.spec.ts` already checks no overflow and 44 px targets at 320 px with the signed-in header | No conflict |
| AC-7 altered approve link | Any token that fails the claim check or the library check redirects to `/account?error=INVALID_TOKEN` (alert "This email change link is not valid") | No conflict |
| AC-4 reused reset link | Used token: library redirect is rewritten to `/reset-password?error=INVALID_TOKEN` ("Request a new link") | No conflict |
| AC-6 other session | `change-password` requires `revokeOtherSessions: true`; `cookieCache` disabled, so B's next `/api/me` answers 401 at once | No conflict |
| AC-3 unverified sign-in | `requireEmailVerification`, `sendOnSignIn: true`; the 403 answer is `email_not_verified` and the sign-in page shows the message and the resend form | No conflict. Note: the sign-up and sign-in verify mails are not counted by `EmailSendLimiter` (only Resend is), so the AC's "leaves room for one more mail at most" is conservative, not exact; the rule "never click Resend" still holds |

No approved criterion is contradicted by the code; every literal difference has a reasonable reading
(ASSUMPTION-1 to ASSUMPTION-4).

### F3: Docs of AC-11

| File | Present on main | Missing |
| --- | --- | --- |
| `.env.example` | All nine variables, no real values; `MAIL_*`/`SMTP_*` share one two-line block comment, `AUTH_SECRET` and `HIBP_ENABLED` each a two-line comment | Nothing required (AC says "already true; keep it true"); see ASSUMPTION-7 |
| `.github/memorybank/decisions.md` | Product scope entry (hosts verify email; Google/Microsoft later); draft schema with `password_hash?` **on `users`** and no auth tables except `auth_identities` | Dated accounts entry (better-auth; NIST rules; change-email two-link flow; MFA later); schema update: hash in `auth_identities`, add `auth_sessions`, `auth_verifications`, `auth_rate_limits` (names match `apps/server/src/db/schema.ts`) |
| `.github/project-config.md` | Auth line says "library chosen in the accounts feature"; Local auth "none yet"; E2E authentication "`none` … skip personas"; Authorization Model is the template placeholder (`_e.g._`) | All four AC-11 items |
| `README.md` | Getting started, Configuration pointing to `.env.example`; no sign-in note | Short "Sign in locally" note pointing to `GET /api/dev/outbox?to=<email>` (and the dev log, which prints links only when `NODE_ENV=development`) |

### F4: Mail budget against `OUTBOX_CAPACITY`

- Existing specs send **no** mail: every server-bound action is mocked or not submitted
  (`CHECK_EMAIL`'s "Send a new link" and `FORGOT_PASSWORD` are never submitted). The only mail comes
  from this story's specs.
- The AC-2 table (19 per repeat, 57 for `--repeat 3`) holds only if each journey runs in **one**
  project, except the AC-3 sign-up journey, which runs once at desktop and once at phone size. A new
  spec file matched by `phone-chromium` or `desktop-webkit` (for example adding journeys to
  `journeys.spec.ts` or `account.spec.ts`) multiplies its mail. ASSUMPTION-5 fixes the placement.
- Capacity is a soft bound: a message only matters until its helper has read it, and helpers poll right
  after the sending action. With 57 messages over a full `--repeat 3` run, no message can be dropped
  unread even if two repeats overlap.

### F5: Existing axe coverage of the AC-9 states

`accessibility.spec.ts` runs only in `desktop-chromium` (1280 x 720) over `SHELL_PAGES` in four theme
states, including explicit Light and explicit Dark. `account.spec.ts` runs in `desktop-chromium` and
`desktop-webkit` (1280 x 720). No axe check runs at 320 px today.

| Page / state | 1280, Light and Dark | 320, Light and Dark |
| --- | --- | --- |
| `/signin` empty | Covered (`SIGN_IN`) | Missing |
| `/signin` invalid-credentials; email-not-verified | Missing | Missing |
| `/signup` empty | Covered (`SIGN_UP`) | Missing |
| `/signup` field errors | Missing | Missing |
| `/signup/check-email` | Covered (`CHECK_EMAIL`) | Missing |
| `/verify-email` expired; invalid | Covered (`VERIFY_EXPIRED`, `VERIFY_INVALID`) | Missing |
| `/forgot-password` empty | Covered (`FORGOT_PASSWORD`) | Missing |
| `/forgot-password` after submit | Missing | Missing |
| `/reset-password` form; invalid; missing token | Covered (`RESET_PASSWORD`, `RESET_INVALID`, `RESET_NO_TOKEN`) | Missing |
| `/account` default | Covered (`account.spec.ts`) | Missing |
| `/account` four link results | Missing (only overflow and tap targets at 320) | Missing |
| `/account` delete dialog open | Covered (`account.spec.ts`) | Missing |
| Signed-in header, user menu open | Missing | Missing |

Missing: 20 states at 320 px and 9 states at 1280 px, each in two themes (about 58 tests). The broken
fixture test (AC-9 negative) exists and must keep passing unchanged.

## Requirements

- **REQ-E2E-001**: The E2E web server shall run with `NODE_ENV=test`, `MAIL_TRANSPORT=outbox`,
  `HIBP_ENABLED=false` and `PUBLIC_ORIGIN` equal to `baseURL`, overriding any developer `.env`. Must. (AC-1)
- **REQ-E2E-002**: The E2E project shall provide helpers for unique emails, unique per-test client IPs,
  outbox polling by kind and a signed-in host. Must. (AC-2, AC-10)
- **REQ-E2E-003**: The suite shall cover sign-up, verification, sign-out, sign-in, forgot and reset
  password, display name, password change, email change and account deletion end to end through the
  real server, with their negative cases. Must. (AC-3 to AC-8)
- **REQ-E2E-004**: Every auth page state in the AC-9 table shall pass the blocking axe check in explicit
  Light and Dark at 320 and 1280 px. Must. (AC-9)
- **REQ-E2E-005**: The full suite shall pass three repeats in parallel without fixed waits or shared data.
  Must. (AC-10)
- **REQ-DOC-001**: `decisions.md`, `project-config.md` and `README.md` shall describe the account model,
  local sign-in, the E2E host helper and the `requireUser` rule; `.env.example` stays complete. Must. (AC-11)

Actor for REQ-E2E: the E2E suite (developer or CI). Actor for REQ-DOC: a contributor reading the docs.
Tracker story: #18.

## BDD Scenarios

```gherkin
Feature: E2E server configuration (AC-1)

  Scenario: Server starts with test mail settings
    Given the Playwright config with webServer.env NODE_ENV=test, MAIL_TRANSPORT=outbox, HIBP_ENABLED=false and PUBLIC_ORIGIN=baseURL
    When a test requests GET /api/dev/outbox?to=<unique email>
    Then the answer is 200 with a "messages" array

  Scenario: Existing specs still pass
    Given the new server environment
    When smoke, journeys, accessibility, account, theme, layout and csp specs run
    Then every test passes

  Scenario: Developer .env cannot switch on SMTP or HIBP (manual, recorded in the PR)
    Given a local .env with MAIL_TRANSPORT=smtp and HIBP_ENABLED=true
    When the E2E suite runs locally
    Then it passes and mail reaches the outbox
```

```gherkin
Feature: Outbox and host helpers (AC-2)

  Scenario: Outbox helper returns the link of the newest message of a kind
    Given a unique email and an action that sends a verify-email message
    When the outbox helper is called for "verify-email"
    Then it returns the first link of the newest verify-email message

  Scenario: Outbox helper names the kind on timeout
    Given a unique email that receives no reset-password message
    When the outbox helper for "reset-password" gives up after at most 10 s
    Then the failure message names "reset-password"

  Scenario: Host helper signs a host in
    Given a fresh browser context with its own random X-Forwarded-For IPv4
    When the host helper runs
    Then it returns a unique email, display name and password
    And the context's GET /api/me answers 200 for that email

  Scenario: Each context has its own client IP
    Given test T in repeat 1 and test T in repeat 2, and a second context B in AC-6
    When their requests reach the server
    Then each carries a different single-value X-Forwarded-For IPv4

  Scenario: Mail budget stays within the outbox
    Given the new specs placed as in ASSUMPTION-5
    When the suite runs with --repeat 3
    Then it sends at most 30 messages per repeat (19 planned) and every helper reads its message
```

```gherkin
Feature: Sign-up, verify, sign-out and sign-in (AC-3)

  Scenario Outline: New host signs up, verifies, signs out and signs back in at <size>
    Given a signed-out visitor at <size>
    When they sign up with a unique email, a display name and a 15+ character password
    Then they are on /signup/check-email
    When they open the verify-email link from the outbox
    Then the header user-menu button shows their display name
    And /account shows their email
    When they choose Sign out in the user menu
    Then the header shows "Sign in"
    And opening /account lands on /signin?next=%2Faccount
    When they sign in there with the same email and password
    Then they are on /account signed in
    Examples:
      | size        |
      | 1280 x 800  |
      | 320 x 568   |

  Scenario: Unverified host cannot sign in
    Given a host who signed up and did not open the link
    When they sign in with the right password
    Then the email-not-verified message and the resend action show
    And they stay signed out
    And their outbox holds 2 verify-email messages

  Scenario: Wrong password
    Given a verified host (host helper) who signed out
    When they sign in with a wrong password
    Then the invalid-credentials error shows and the URL stays /signin
```

```gherkin
Feature: Forgot password (AC-4)

  Scenario: Reset by email, old password refused, link single-use, unknown email silent
    Given a unique email with no account and a verified, signed-out host
    When the unknown email is submitted at /forgot-password
    Then the "if an account exists" message shows
    When the host's email is submitted
    Then the same message shows and a reset-password message reaches the host's outbox
    And the unknown address's outbox is still empty
    When the host opens the reset link and sets a new valid password
    Then sign-in with the new password succeeds
    And sign-in with the old password shows invalid credentials
    When the host opens the same reset link again
    Then the reset page shows the invalid-link state with "Request a new link"
```

```gherkin
Feature: Change display name (AC-5)

  Scenario: Saved name shows in the header and survives a reload
    Given a signed-in host on /account
    When they save a new display name
    Then the header user-menu button shows it, also after a reload

  Scenario: Empty name is refused
    Given a signed-in host on /account
    When they save an empty or whitespace-only display name
    Then the field shows an error and the header keeps the old name
```

```gherkin
Feature: Change password (AC-6)

  Scenario: Change signs out the other session
    Given the host signed in in context A and context B, each with its own IP
    When A changes the password correctly
    Then A stays on /account signed in
    And B's next load of /account lands on /signin?next=%2Faccount
    And sign-in with the new password succeeds and with the old one shows invalid credentials

  Scenario: Wrong current password
    Given the host signed in in contexts A and B
    When A submits a wrong current password
    Then the current-password field shows the invalid-current-password error
    And B still loads /account signed in
```

```gherkin
Feature: Change email (AC-7)

  Scenario: Approve then verify
    Given a signed-in host and a new unique email
    When they request the change on /account
    Then a change-email-approve message reaches the current address
    When they open the approve link
    Then /account shows "Change approved" and a change-email-verify message reaches the new address
    When they open the verify link
    Then /account shows the email-changed status and the new email
    When they sign out and sign in with the new email
    Then sign-in succeeds, and with the old email invalid credentials show

  Scenario: Altered approve link
    Given a requested change and its approve link with an altered token
    When the host opens it
    Then /account shows the invalid-link alert and the old email
```

```gherkin
Feature: Delete account (AC-8)

  Scenario: Wrong password keeps the account
    Given a signed-in host with the delete dialog open and the check loaded
    When they confirm with a wrong password
    Then the dialog shows the invalid-current-password error and the host stays signed in

  Scenario: Correct password deletes the account
    Given a signed-in host with the delete dialog open and the check loaded
    When they confirm with the correct password
    Then / shows the deletion confirmation and the header shows "Sign in"
    And an account-deleted message reaches their outbox
    And signing in with the old email and password shows invalid credentials
```

```gherkin
Feature: Accessibility of auth pages (AC-9)

  Scenario Outline: No blocking axe violation in a missing combination
    Given <state> reached as the AC-9 table says
    And the theme is <theme> and the viewport is <viewport>
    When blockingAxeRules runs
    Then it returns no rule

    Examples:
      | state                                         | theme          | viewport   |
      | /signin with invalid credentials (mocked 401) | explicit Light | 320 x 568  |
      | /signin with email not verified (mocked 403)  | explicit Dark  | 1280 x 800 |
      | /signup with field errors                     | explicit Light | 1280 x 800 |
      | /forgot-password after submit (unknown email) | explicit Dark  | 320 x 568  |
      | /account?email=approved                       | explicit Light | 1280 x 800 |
      | signed-in header with the user menu open      | explicit Dark  | 320 x 568  |

  # The rows are samples: the spec covers every "Missing" cell of F5 in both themes.

  Scenario: The broken fixture still fails
    Given the broken fixture page
    When the same checks run
    Then they report "button-name" and "viewport sets user-scalable=no"
```

```gherkin
Feature: Stability (AC-10)

  Scenario: Three repeats pass
    When node .github/scripts/test/test.mjs e2e --scope all --repeat 3 runs
    Then every test passes in all three repeats

  Scenario: No hard-coded emails, IPs or sleeps in the new specs
    Given the new specs and helpers
    When they are reviewed
    Then every email and X-Forwarded-For value comes from the AC-2 helpers
    And no spec calls page.waitForTimeout or sleeps
```

```gherkin
Feature: Docs (AC-11)

  Scenario: A contributor signs in locally from the docs
    Given README.md and project-config.md
    When a contributor follows "Sign in locally"
    Then they sign up and open the verify link from GET /api/dev/outbox?to=<email> or the dev log

  Scenario: Docs hold no secrets
    When the changed docs are reviewed
    Then they contain no secret, real SMTP credential or real email address
```

## Test Awareness Matrix

| Category | Applicable? | Notes / What to Test |
| --- | --- | --- |
| **Unit Tests (Backend)** | Not Applicable | No server code changes |
| **Unit Tests (Frontend)** | Not Applicable | No web code changes |
| **API Integration Tests** | Not Applicable | Outbox, limits and auth routes already have integration specs (`dev-outbox.spec.ts`, `auth-*.spec.ts`) |
| **E2E / Playwright Tests** | Required | AC-1 to AC-10: helpers, seven journeys with negatives, axe states, three repeats |
| **Accessibility (WCAG 2.2 AA)** | Required | AC-9 missing combinations (F5) through `blockingAxeRules` |
| **Translations / i18n** | Not Applicable | No new UI strings; assertions use the existing English copy |
| **Role-Based / Authorization** | Recommended | AC-3 and AC-6: signed-out and revoked sessions redirect `/account` to `/signin?next=%2Faccount` |
| **Security (OWASP)** | Recommended | AC-4 unknown email gets the same answer and no mail (no account enumeration); AC-6 session revocation; AC-7 altered token refused; AC-11 no secrets in docs |
| **Docs review** | Recommended | AC-11 items in F3; manual review by `@code-review`, no automated test |

### E2E / Playwright (Required)

- **What**: AC-2 helpers in `e2e/helpers/` (unique email, random IPv4, outbox poll by kind with optional
  minimum count, host helper, IP-carrying context factory for a second context); journeys for AC-3 to
  AC-8; `webServer.env` change for AC-1.
- **Why**: AC-1 to AC-8, AC-10.
- **Watch out for**:
  - The random IP must be set per test through a fixture (for example an overridden `extraHTTPHeaders`
    or `context`/`request` fixture computed inside the test), not `test.use({ extraHTTPHeaders })` with
    a module-level constant, which is shared by all tests of the file and all repeats.
  - `browser.newContext()` for context B does not inherit the fixture headers: pass a new random IP.
  - API calls from Node (`request` fixture, `page.request`) that change state need `Origin: <baseURL>`
    or the app answers `403 origin_rejected`; `GET /api/dev/outbox` needs no Origin.
  - Mail is sent after the HTTP answer: always poll. AC-3 unverified needs "at least 2 `verify-email`
    messages", so the outbox helper needs a minimum-count (or "newer than") option.
  - AC-4 absence check: submit the unknown email before the known one and assert the unknown outbox is
    still empty after the known message arrived; that proves the server processed it without a sleep
    and without an extra mail.
  - The outbox message has no `to` field; filter by `kind` and take `links[0]` of the newest.
  - AC-7 altered link: change characters in the token's signature part; the redirect is
    `/account?error=INVALID_TOKEN`.
  - AC-8: the confirm button is disabled until `/api/me/deletion-check` answers; rely on auto-wait.
  - Passwords: 15 to 128 code points, not on the common list, without the email or display name.
    Generate them from random bytes too.
  - After verification the app lands on `/w/<id>`; assert signed-in state through the header, not the URL.
  - Keep journeys out of files matched by `phone-chromium` and `desktop-webkit` (F4), except the AC-3
    phone run.
  - Follow `e2e/` conventions: `@TEST` tag in describe titles, Given/When/Then comments, role-based
    locators as the existing specs use (the project has no `data-testid` convention beyond
    `content-column`).

### Accessibility (Required)

- **What**: the F5 "Missing" cells, explicit Light and explicit Dark only (`THEME_STATES[0..1]`), at
  `PHONE` (320 x 568) and an explicit `DESKTOP` (1280 x 800) viewport.
- **Why**: AC-9.
- **Watch out for**: mocked sign-in answers use the `ApiError` shape
  (`{ "error": { "code": "invalid_credentials", "message": "…" } }`, status 401; `email_not_verified`,
  403); signed-in states need the three mocks of `signInAsAda` (`/api/me`, `/api/me/deletion-check`,
  `/api/workspaces`); `/forgot-password` after submit needs the per-test IP and a helper email, not a
  fixed one; wait for the state (alert, status, open panel) before running axe; do not duplicate the
  covered 1280 px cases.

### Role-Based / Authorization and Security (Recommended)

- **What**: covered inside the AC-3, AC-4, AC-6 and AC-7 journeys; no separate specs.
- **Why**: AC-3, AC-4, AC-6, AC-7, AC-11.
- **Watch out for**: no tokens, passwords or emails in test titles or logs.

## Assumptions

- **ASSUMPTION-1**: AC-3 "they land on the app signed in" means "signed in anywhere in the app": since
  #19 the default destination is `/w` (redirecting to `/w/<personalWorkspaceId>`). The test asserts the
  header user-menu button with the display name and then `/account` showing the email, not a URL.
- **ASSUMPTION-2**: "The header shows their display name" is checked on the user-menu button inside
  `banner`, located by name; the workspace switcher button before it is ignored.
- **ASSUMPTION-3**: AC-3's note on the per-email send limit is conservative: the sign-up and sign-in
  verify mails are not counted by `EmailSendLimiter` (only Resend, password-reset requests and
  change-email mails are). The test still never clicks Resend, as the AC says.
- **ASSUMPTION-4**: The AC-8 delete journey waits for the deletion check (confirm button enabled)
  before confirming; a fresh host has only the personal workspace, so `blocking` is empty.
- **ASSUMPTION-5**: New journeys live in new spec files matched only by `desktop-chromium`. The AC-3
  phone run is a second test (or a `test.use({ viewport: PHONE })` describe) in the same file, so the
  budget stays at 19 mails per repeat. New AC-9 axe tests that sit in `account.spec.ts` also run in
  `desktop-webkit`; they send no mail, so that is acceptable.
- **ASSUMPTION-6**: Existing axe tests at the Desktop Chrome viewport (1280 x 720) count as the
  1280 px combination for AC-9; axe results do not depend on the extra 80 px of height. New 1280 px
  tests use the explicit `DESKTOP` (1280 x 800) viewport.
- **ASSUMPTION-7**: `.env.example` already satisfies AC-11 (grouped comments for the mail block count as
  the one-line comment); no edit is needed. Adding one comment line per SMTP variable is allowed but not
  required.
- **ASSUMPTION-8**: The `/api/me` mock "that exists" is `signInAsAda` in `account.spec.ts`; moving it
  to `e2e/support/` to share it with the header-menu axe test is in scope and not a duplicate.
- **ASSUMPTION-9**: The Authorization Model text states `requireUser` (401 `unauthenticated`, then
  `c.var.user`) and 403 for authorization failures, as AC-11 says. To stay accurate with #19 to #24 it
  may add that a non-member asking for a workspace gets `404 workspace_not_found` (ids are not
  probed); the full workspace rule is #25's job.
- **ASSUMPTION-10**: The dev log mentioned in the local sign-in docs prints links only with
  `NODE_ENV=development` (the `.env.example` default); the docs say so.

## Open Questions

None blocking. Non-blocking (answered by the assumptions above, listed for `/story`):

1. AC-9 1280 px: do the existing 1280 x 720 axe tests count? Assumed yes (ASSUMPTION-6).
   Options: count them / re-run every 1280 state at 1280 x 800.
2. AC-11 Authorization Model: mention the workspace `404` for non-members now or leave it to #25?
   Assumed: one sentence now, detail in #25 (ASSUMPTION-9).
3. AC-11 `.env.example`: is the grouped mail comment enough? Assumed yes (ASSUMPTION-7).

## Discovered Requirements

- **E2E suite timeout**: `.github/scripts/test/suites/e2e.json` has `timeoutSeconds: 900`. About 70
  new tests, times 3 for `--repeat 3`, may approach it on slower machines. If the AC-10 run times out,
  raising the timeout is test infrastructure within this story; otherwise track it separately.
- **Workspace E2E**: invitation mail and workspace journeys will reuse the AC-2 helpers and add mail to
  the outbox budget; #25 should check the 30-per-repeat cap of AC-2.
