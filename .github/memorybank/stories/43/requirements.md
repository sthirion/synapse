# Requirements: #43 Load test for 500 participants

**Story**: [#43](https://github.com/sthirion/synapse/issues/43) | **Scope**: `[test]` | **Effort**: M
**Feature**: live-session-engine (design.md, "Load Testing"; TASK-014)
**Depends on**: #37 (closed). Independent of the quiz stories #100 to #106.
**Mode**: approved AC. The criteria below are copied verbatim from `context.md`.

As the team, we want to measure one session with 500 participants before launch, so that we know the single VPS process
meets the capacity and latency targets.

## Scope

In scope: a Node load script that starts the built server, a load-only answer slide type that lives next to the script, a
manual GitHub Actions workflow, and the first results in `decisions.md`.

Out of scope:

- Changes under `apps/` and `packages/`: no new route, event, error code, environment variable or slide type there.
  `e2e/package.json` and the lockfile may change (ASSUMPTION-11).
- Running against an address that is already in use, such as the live site. The script only tests a server it started.
- Quiz scoring under load, and any load check on pull requests (#106, `integration` suite). The two stay separate.
- Browsers, images, displays, reconnects, several sessions at once, and fixing a performance problem found here.

## Codebase Findings

Checked on the story branch. "New" marks what the earlier refinement did not have.

### Starting the server

| Finding | Where | Effect |
| --- | --- | --- |
| `startServer({ env, write, slideRegistry })` accepts a registry. The API and the live engine both use it. `tsc` compiles it to `dist/server.js` | `server.ts`, `app.ts` | A load-only type can be passed in from outside. No config switch is needed (AC-1) |
| New: `OwnServer` (#42) starts `dist/index.js`, which calls `main()` without a registry | `e2e/support/own-server.ts`, `index.ts`, `main.ts` | It cannot pass the load-only type. The script needs its own small entry file under `e2e/load/`, run as the separate process, that imports `dist/server.js` and calls `startServer` |
| New: `own-server.ts` is TypeScript with constructor parameter properties, which Node's built-in type stripping does not support. Playwright compiles it for the specs | `own-server.ts` | `node e2e/load/live-load.mjs` cannot import it. Reuse its approach, not the file |
| New: its approach fits: a free port on `127.0.0.1`, `mkdtemp`, `node` directly instead of npm, waiting for the `server_started` log line, a kill on `exit`, a forced kill after 15 s, `rm` with retries | `own-server.ts` | Follow it, so both start servers in the same way |
| New: `OwnServer` stops reading log lines once the server listens | `own-server.ts` | The script must read stdout for the whole run, because an `error` line fails it (AC-3) |
| New: `OwnServer` passes on all of `process.env` | `own-server.ts`, `config.ts` | The script must not pass on `SESSION_MAX_PARTICIPANTS`, `STATIC_DIR` or `AUTH_SECRET` from the shell, or the limits may not be the defaults (AC-1) |
| New: only `main()` handles `SIGTERM`; `startServer` alone does not | `main.ts` | The entry file needs a stop of its own, or the script kills it. The temporary data is thrown away, so a kill is safe once the database has been read |
| With `NODE_ENV=production` the outbox is refused and SMTP is required | `config.ts`, `app.ts` | Run the build with `NODE_ENV=test`, as the E2E suite does (ASSUMPTION-2) |

### Filling and measuring the session

| Finding | Where | Effect |
| --- | --- | --- |
| `content` is the only built-in type and takes no answers | `packages/shared/src/slides/definitions.ts` | A type that accepts answers is needed |
| A type that accepts responses needs a response schema and `createAggregator`, or the registry throws | `slides/registry.ts` | The load-only type defines both |
| The fixture types of #37 are in `apps/server/test/fixtures/`, which `tsc` does not compile | `apps/server/tsconfig.json` | The script defines its own small type |
| Both web registries need a module for every type in `slideTypeDefinitions` | `apps/web/src/slides/` | The type must not be added to `@synapse/shared`. The script opens no web page |
| The join limit counts failed codes only (30 per minute per IP) | `live/limits.ts` | 500 joins from one machine need no exception |
| Sign-up is limited to 3 per minute per IP | `auth/limits.ts` | One host per run on a new database stays below it |
| State-changing HTTP calls need `Origin` equal to `PUBLIC_ORIGIN`; a socket with another `Origin` is refused | `live/origin.ts` | The script sends it on both |
| Each socket may send 20 messages per second | `message-limiter.ts` | Participants send one. The host paces its changes (AC-3) |
| Every participant needs its own cookie from `POST /api/live/join` | `live/cookies.ts`, `access.ts` | The script keeps one cookie per participant |
| An answer is acked only after it is stored, in batches every 25 ms. A failed write gets no ack | `session-responses.ts`, `response-queue.ts` | A missing ack is an error (AC-2) |
| `submitted_at` is the arrival time at the server in milliseconds | `session-responses.ts`, `db/schema.ts` | The 2000 ms spread can be measured from the rows |
| The database uses WAL | `db/sqlite.ts` | The script can read it, read-only, while the server runs |
| The host's `counts` and `results` are throttled to one per 250 ms | `session-responses.ts` | "Stored" is checked in the database |
| `next` is `invalid_command` in the lobby; `start` opens slide 0. A `next` on the last slide changes nothing | `state-machine.ts` | The host sends `start` first. 21 slides give exactly 20 changes |
| A new presentation has one untitled `content` slide, which blocks a session start | `socket-responses-registry.spec.ts` | The script fills or removes it (AC-1) |
| 500 is both the default and the maximum per session | `config.ts` | The script uses the default |

### Tooling

| Finding | Where | Effect |
| --- | --- | --- |
| `e2e/package.json` declares neither `better-sqlite3` nor `zod`; they resolve only through hoisting | `e2e/package.json` | Declare what the script imports (ASSUMPTION-11) |
| `e2e` runs `e2e/**/*.spec.ts` only; `unit` covers `apps/server` and `packages/shared` | `suites/*.json` | CI does not pick up `live-load.mjs`. Tests of its calculations fit in an `e2e` spec without a browser |
| New: the server of the E2E suite is started with `npm start` and no registry | `playwright.config.ts` | An `e2e` spec can prove the `unknown_slide_type` criterion for the real load-only type |
| New: ESLint applies `no-undef` to `.mjs` files and no Node globals are configured | `eslint.config.mjs` | Import `process`, timers and similar from `node:` modules, or `npm run lint` fails |
| A manual workflow can be started only once its file is on `main` | GitHub Actions | The first run in this story is local (AC-5) |

## Definitions

| Term | Meaning |
| --- | --- |
| Client | The host socket and the 500 participant sockets: 501 in total, WebSocket only, no automatic reconnect |
| Change time | As in AC-3. All times come from one monotonic clock in the script |
| p50, p95 | Nearest rank over the sorted values. For 20 change times: the 10th and the 19th |
| Ack time | From sending an answer until its ack arrives, per participant |
| Error | As listed in AC-3 |

## Requirements

All are priority Must, tracker story #43. The actor is a team member who runs the script or the workflow.

| ID | The system shall | Precondition | AC |
| --- | --- | --- | --- |
| REQ-LIVE-043-1 | start the built server with a load-only slide type and fill a session with 500 participants | `npm run build` has run | AC-1 |
| REQ-LIVE-043-2 | check that 500 answers sent within 2 seconds are acknowledged and stored | 500 participants connected | AC-2 |
| REQ-LIVE-043-3 | measure 20 slide changes and fail when a target is missed | 500 participants connected | AC-3 |
| REQ-LIVE-043-4 | give the same report locally and from a manual workflow only | None | AC-4 |
| REQ-LIVE-043-5 | keep the first measured numbers | A finished run | AC-5 |

## Acceptance Criteria

### AC-1: Built server, load-only slide type, 500 participants

- Given a finished `npm run build`, when a team member runs `node e2e/load/live-load.mjs`, then the script starts the compiled server in a separate process, on a free local port, with a new temporary database and data folder and the default limits, and passes it the built-in slide types plus one load-only type that accepts one answer.
- Then, through the public API, it signs up and verifies one host, creates a presentation of 21 slides (one answer slide, then 20 `content` slides), starts a session, joins 500 participants with different nicknames and connects the 501 clients.
- Then all 21 slides are ready before the session starts: every `content` slide has a title, and the untitled slide that a new presentation starts with is filled or removed.
- Then the measurements start only after all 501 clients have received their first `state`, in the lobby.
- When the run ends, passed or failed, then the server process has stopped and the temporary folder is removed.
- Given the finished story, then the load-only type exists only under `e2e/load/`, and nothing under `apps/` or `packages/` has changed.
- Negative: given a server started with `npm start`, when an editor adds a slide of the load-only type, then the answer is `400 unknown_slide_type`.
- Negative: given no build, when the script runs, then it exits non-zero with a message that names `npm run build`.
- Negative: given a join or connection that fails, then the script takes no measurements, reports how many of the 500 joined and connected with the error codes, and exits non-zero.

### AC-2: 500 answers within 2 seconds

- Given 501 connected clients in the lobby, when the host sends `start`, then the answer slide (slide 0) opens and every client receives it. This change is not one of the 20 in AC-3.
- Given the open answer slide has reached all 500 participants, when each sends one answer, spread evenly over 1.5 seconds, then all 500 acks are `{ "ok": true }`.
- Then the script reads the server's database and finds exactly 500 answers for that slide, one per participant, each with the option that participant sent.
- Then the first and last stored `submitted_at` are at most 2000 ms apart. A larger spread fails the run as "load too slow: {n} ms", separately from lost answers.
- Then the report gives p50 and p95 of the ack time next to the design target of 300 ms. Missing that target is shown as "missed" but does not fail the run. This departs from design.md and tasks.md.
- Negative: given an ack that is missing or refused, or an answer that is not stored or stored with another option, then the report gives the number of each and the error codes, and the script exits non-zero.

### AC-3: 20 slide changes

- Given 500 connected participants and a finished answer check, when the host sends `next` 20 times, each at least 250 ms after the previous change has reached every client, then the script reports p50, p95 and the maximum of the 20 change times. A change time runs from just before the host sends `next` until the last of the 501 clients has received a `state` with the new `slideIndex`. Percentiles use nearest rank.
- Given p95 is 1000 ms or less and there is no error in the whole run, then the script exits 0.
- Negative: given p95 is over 1000 ms, then the report says so and the script exits non-zero.
- Negative: given a client that does not receive a change within 10 seconds, then the report gives the change and the number of clients that missed it, and the script exits non-zero whatever p95 is.
- Negative: given any other error, then the script exits non-zero. An error is a refused or failed HTTP call; a refused, failed or lost connection; an ack that is not `{ "ok": true }` or does not arrive within 10 s; a `state` that does not arrive within 10 s; or a server log line of level `error`.

### AC-4: Same report locally and from the manual workflow

- Given a run that reached the measurements, passed or failed, when it ends, then the script prints one report with: date, commit (plus "uncommitted changes" when there are any), machine (CPU model, number of cores, memory, operating system), Node version, participants joined and connected, answers acknowledged and stored, answer spread, ack p50 and p95, change p50, p95 and maximum, number of errors by kind, and the result per target.
- Given `.github/workflows/load-test.yml` on `main`, when a team member starts it by hand, then it installs, builds and runs the same command, shows the same report in the log and the run summary, and fails when the script exits non-zero.
- Then the workflow has `workflow_dispatch` as its only trigger, `contents: read` as its only permission, no secrets, a time limit of 15 minutes, and actions pinned to a commit as in `ci.yml`.
- Negative: given a push or a pull request, then neither the workflow nor any CI job or test suite runs the script.
- Negative: given a run that hangs, then the script stops itself after 5 minutes, stops the server and exits non-zero.
- The report has no host name, user name, folder path, email, cookie or token: the repository and its logs are public.

### AC-5: First run recorded

- Given the finished script, when it is run on the development machine before the pull request, then a dated entry in `.github/memorybank/decisions.md` records: machine, Node version, commit as in the report, change p50 and p95, ack p50 and p95, answers stored and errors.
- Then the entry gives the base commit plus "uncommitted changes", because the script itself is not committed yet at that time. The server code is the same as in that commit, so the numbers stay valid.
- Then the entry says that the clients ran on the same machine as the server, and that these are not the numbers of the VPS.
- Negative: given a first run that misses a target, then its real numbers are recorded with "missed", no target is relaxed, and the cause is reported as a separate bug.

### Authorization (all AC)

- Permissions do not change. The host is a normal account that owns its personal workspace (`content.edit`, `session.run`); participants use the public join. The script bypasses no check.

## BDD Scenarios

```gherkin
Feature: Load test of one session with 500 participants

  # AC-1
  Scenario: The script fills a session on the built server
    Given a finished production build
    When a team member runs the load script
    Then a session with 1 host and 500 connected participants exists on a temporary server
    And the server is stopped and its data removed when the run ends

  Scenario: The load-only slide type is unknown to a normal server
    Given a server started with "npm start"
    When an editor adds a slide of the load-only type
    Then the answer is 400 "unknown_slide_type"

  Scenario: There is no build
    Given the server has not been built
    When a team member runs the load script
    Then it exits non-zero and names "npm run build"

  Scenario: Not everyone can join
    Given one of the 500 joins is refused
    When the load script runs
    Then it reports 499 joined participants and the error code
    And it exits non-zero without measuring

  # AC-2
  Scenario: The deck is ready and the host opens the answer slide
    Given a presentation whose 21 slides are all ready
    And a started session with 501 connected clients in the lobby
    When the host sends "start"
    Then all 501 clients receive the open answer slide

  Scenario: 500 answers within 2 seconds are stored
    Given 500 connected participants and an open answer slide
    When each participant answers once, spread over 1.5 seconds
    Then 500 acks are ok
    And the database holds 500 answers, one per participant, with the options they sent

  Scenario: An answer is lost
    Given 500 connected participants and an open answer slide
    When 499 of the 500 answers are stored
    Then the report says that 1 answer is missing
    And the script exits non-zero

  Scenario: The answers arrived too slowly
    Given 500 stored answers whose first and last are 2300 ms apart
    When the script checks the load
    Then the report says "load too slow: 2300 ms"
    And the script exits non-zero

  Scenario: Acks miss the design target
    Given a run without errors whose ack p95 is 301 ms and change p95 is 1000 ms
    When the run ends
    Then the report shows the ack target as "missed"
    And the script exits 0

  # AC-3
  Scenario: Slide changes meet the target
    Given 500 connected participants
    When the host changes the slide 20 times and p95 is 1000 ms with no errors
    Then the script reports p50, p95 and the maximum
    And it exits 0

  Scenario Outline: Slide changes miss the target
    Given 500 connected participants
    When the host changes the slide 20 times and <problem>
    Then the report names the problem
    And the script exits non-zero

    Examples:
      | problem                                  |
      | p95 is 1001 ms                           |
      | one client never receives the 7th change |
      | one participant's connection is lost     |
      | the server logs a line of level "error"  |

  # AC-4
  Scenario: The manual workflow gives the same report
    Given the workflow file is on main
    When a team member starts the workflow by hand
    Then the run summary shows the report with the same fields as a local run

  Scenario: A pull request does not start the load test
    Given a pull request to main
    When CI runs
    Then no job runs the load script

  Scenario: A run hangs
    Given a run that has not finished after 5 minutes
    When the time limit passes
    Then the script stops the server and exits non-zero

  # AC-5
  Scenario: The first numbers are recorded
    Given the first local run has finished
    When the pull request is made
    Then decisions.md holds the machine, Node version, base commit with "uncommitted changes", p50, p95, stored answers and errors
    And says that they are not the numbers of the VPS

  Scenario: The first run misses a target
    Given a first run with a p95 over 1000 ms
    When the numbers are recorded
    Then decisions.md holds the real numbers marked "missed"
    And the target is unchanged
```

## Test Awareness Matrix

| Category | Applicable? | What to test | Why | Watch out for |
| --- | --- | --- | --- | --- |
| **Unit Tests (Backend)** | Not Applicable | None in the `unit` suite | No code under `apps/` or `packages/` changes | The script's calculations are tested in the E2E row |
| **Unit Tests (Frontend)** | Not Applicable | None | No web code changes | None |
| **API Integration Tests** | Not Applicable | None new | No server code changes. `socket-responses-registry.spec.ts` already covers the registry option | #106 adds its own load-shaped test for quiz |
| **E2E / Playwright Tests** | Required | Specs without a browser. (1) Pure functions: nearest-rank percentiles; pass or fail with a change p95 of 1000 and 1001 ms, a missing, refused or changed answer, a spread of 2000 and 2001 ms, a missed `state`, a lost connection, a server `error` line, and a missed ack target that does not fail. (2) 499 of 500 joined gives a failure with the counts and codes and no measurements. (3) The report holds only the fields of AC-4. (4) The normal E2E server answers `400 unknown_slide_type` to the load-only type | AC-1 to AC-4: a successful run never shows that the script can fail | Importing the functions must not start a run, and no spec may run the script (AC-4). Take the type's name from `e2e/load/`, so that the test follows a rename |
| **Load Test** | Recommended | Manual: one full local run; a run without a build; no server process or temporary folder left after a passed, a failed and a timed-out run; one workflow run after the merge | AC-1 to AC-5 | Manual by design. Close other programs. Clients and server share the machine, so times are higher than from real phones |
| **Accessibility (WCAG 2.2 AA)** | Not Applicable | None | No user interface | None |
| **Translations / i18n** | Not Applicable | None | Output is for the team, in English | None |
| **Role-Based / Authorization** | Not Applicable | None | No permission changes | None |
| **Security (OWASP)** | Recommended | Review: only trigger and permission of the workflow, no secrets, nothing personal in the report, load-only type only under `e2e/load/` | AC-1, AC-4 | Print server log lines by event name and count, not in full. Error messages can hold a folder path |
| **Documentation** | Recommended | Review of the `decisions.md` entry against the report; `npm run lint` checks the format | AC-5 | The file also has the user's "Weighted voting belongs to ranking" entry, not committed yet. Keep it; the user chose to commit it with this story |

## Assumptions

- ASSUMPTION-1 (gap: "enabled by config" in tasks.md does not exist): the load script's own entry file passes the type to
  `startServer` through its existing `slideRegistry` option. No test type and no switch for it reach production code.
- ASSUMPTION-2 (gap: "production build"): it means the compiled output of `npm run build`, run with `NODE_ENV=test`, the
  outbox and `LOG_LEVEL=info`. Compared with `NODE_ENV=production` this changes mail, the `Secure` flag on cookies and the
  online password check, none of which is part of what is measured. The user approved this.
- ASSUMPTION-3 (gap: wait for quiz slides?): no. #43 needs only an answer, and engine numbers without scoring are a useful
  baseline.
- ASSUMPTION-4 (gap: "every client"): the host and all participants. A display is one more socket and is left out.
- ASSUMPTION-5 (gap: what the 2 seconds are measured on): the stored arrival times, not the sending times.
- ASSUMPTION-6 (gap: "stored"): rows in the database file, because `counts` is throttled and `results` come from memory.
- ASSUMPTION-7 (gap: how the script finds the build): it checks that the compiled server and `@synapse/shared` exist. It
  does not check that the build is up to date.
- ASSUMPTION-8 (gap: where the report goes): standard output, and the run summary in GitHub Actions. No file is written to
  the repository.
- ASSUMPTION-9 (gap: Node version of the workflow): from `.nvmrc` (24), as the E2E job. The report always shows the version.
- ASSUMPTION-10 (gap: number of runs): one run of 20 changes. With 20 values, p95 allows one slow change; the maximum is
  reported so that it stays visible.
- ASSUMPTION-11 (gap: dependencies): every package the script imports is declared in `e2e/package.json` as a development
  dependency, in the version range the repository already uses, and the lockfile changes with it. No package is added that
  the repository does not have yet.
- ASSUMPTION-12 (gap: the specs fail the run above 300 ms for acks, the AC do not): settled by the user. A missed ack target
  does not fail the run, and the `decisions.md` entry of AC-5 records this deviation from design.md and tasks.md.
- ASSUMPTION-13 (gap: which targets make up "a target" in AC-5): the change p95, the 500 stored answers, the 2000 ms spread
  and the ack p95. A missed ack target is therefore also recorded as "missed" and reported as a bug.

## Discovered Requirements

- **Measure on the VPS before launch**: the story's goal is about the VPS process, but the app is not deployed yet. When it
  is, run the script there at a quiet time and add the numbers to `decisions.md`. Clients would share its CPU, so the result
  is on the safe side.

## Open Questions

None. No approved criterion conflicts with the current code. The two questions of the earlier refinement are settled: the
first run is on the development machine, and an ack p95 over 300 ms does not fail the run.

**Tracker verdict**: Not needed. The criteria are the story's current AC, unchanged.
