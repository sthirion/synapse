# Requirements: 100 — Scored answers: slide check, answer time and points

Mode: approved AC. The acceptance criteria below are copied verbatim from the tracker (`context.md`). Scenarios,
matrix and assumptions are derived from them and the current codebase. Scope: backend.

## Requirements

| ID | The system shall | Actor | Precondition | Priority | AC |
| --- | --- | --- | --- | --- | --- |
| REQ-LIVE-001 | refuse a well-formed answer that the slide type does not accept | Participant | Slide type defines `acceptsResponse` | Must | AC-1 |
| REQ-LIVE-002 | score an accepted answer and store the score with it | Participant | Open slide, type defines `score` | Must | AC-2 |
| REQ-LIVE-003 | measure the answer time on the server only | Participant | Open scored slide | Must | AC-3 |
| REQ-LIVE-004 | replace score and time together with a changed answer | Participant | Type allows answer changes | Must | AC-4 |
| REQ-LIVE-005 | keep answer time and scores correct over a restart | Server | Active session | Must | AC-5 |
| REQ-LIVE-006 | pass the stored score to `feedback` | Host, participant | Phase `results`, participant answered | Must | AC-6 |
| REQ-LIVE-007 | add `responses.response_ms` without changing existing data | Server | Database at `0004_flashy_bulldozer` or empty | Must | AC-7 |
| REQ-LIVE-008 | keep types without the new members unchanged | Participant, host | Type without `acceptsResponse` and `score` | Must | AC-8 |
| REQ-TEST-001 | select dependent tests for a shared-only change | Developer, agent | Built workspace, change in `packages/shared/src` | Must | AC-9 |

All rows trace to tracker story 100.

## Acceptance Criteria

"Test type" means a slide type from the server test fixtures. "Nothing is stored or counted" means no new or
changed `responses` row, and no change in `counts` or `results`.

### AC-1: A slide can refuse a well-formed answer

- Given an open slide whose type defines `acceptsResponse`, when a participant sends an answer that passes the
  response schema and `acceptsResponse(config, response)` returns `false`, then the ack is `invalid_response` and
  nothing is stored or counted.
- The check gets the slide's config from the session snapshot and the answer as the schema parsed it. It runs right
  after the schema check, so a refused answer is `invalid_response` also on a closed slide or after an earlier
  answer. The earlier answer stays as it was.
- After a refusal, the participant can still send a fitting answer while the slide is open, and it is accepted.
- Negative: given an answer that fails the response schema, when it is sent, then the ack is `invalid_response` and
  `acceptsResponse` is not called.
- Negative: given `acceptsResponse` throws, when an answer is sent, then the ack is `invalid_response`, nothing is
  stored or counted, and one error is logged with ids and the error name, without the answer.

### AC-2: An accepted answer is scored and stored with its score

- Given an open slide whose type defines `score`, when a participant's answer is accepted, then
  `score(config, response, { elapsedMs, limitMs })` is called and its result is stored in `responses.score` in the
  same write as the answer, before the ack `{ "ok": true }`.
- A score of `0` is stored as `0`, not `null`.
- The score is not in the ack, and storing it sends no `state` or `feedback`.
- Negative: given an answer refused with `forbidden` (a host, a display or a removed participant), `session_ended`,
  `not_current_slide`, `invalid_response`, `already_answered` or `answers_closed`, when it is sent, then `score` is
  not called and no stored score changes. The one exception is an `invalid_response` caused by `score` itself (next
  point).
- Negative: given `score` throws or returns something other than an integer (for example `NaN` or `1.5`), when an
  answer is sent, then the ack is `invalid_response`, nothing is stored or counted, one error is logged with ids and
  the error name, and answers of other participants are still accepted.
- Negative: given `timeLimitMs(config)` throws while an answer to a scored slide is being timed, when the answer is
  sent, then the result is the same as when `score` throws, and `score` is not called. For a type without `score`,
  `timeLimitMs` is not called for an answer.

### AC-3: Answer time comes from the server only

- Given an open scored slide with a time limit, when a participant's answer is accepted, then
  `elapsedMs = receivedAt - (deadline - limitMs)`, clamped to `0..limitMs`, is passed to `score` and stored in
  `responses.response_ms`. `receivedAt` is the server time that is also stored as the answer's `updated_at`, and
  `limitMs` is the type's `timeLimitMs(config)`.
- Boundaries, for a limit of 20000 ms:

  | Server receives the answer | Result |
  | --- | --- |
  | At the opening | `elapsedMs` 0 |
  | 5000 ms after the opening | `elapsedMs` 5000 |
  | 1 ms before the deadline | `elapsedMs` 19999 |
  | At the deadline | `answers_closed`, nothing stored |
  | Before the opening, because the server clock was set back | `elapsedMs` 0 |

- Given the host leaves an open slide and returns before its deadline, when a participant then answers, then the
  time counts from the first opening.
- Given a scored slide without a time limit, when a participant's answer is accepted, then `score` gets
  `{ elapsedMs: 0, limitMs: null }`, the score is stored and `response_ms` is `null`.
- Negative: given a `respond` message with an extra key such as `elapsedMs` or `score` next to `slideId` and
  `payload`, when a participant sends it, then the ack is `invalid_response` and nothing is stored or counted.

### AC-4: A changed answer replaces its score and time

- Given a scored type with `allowAnswerChange: true` and a stored answer, when the participant sends a different
  answer while the slide is open, then `payload`, `score`, `response_ms` and `updated_at` are all replaced with the
  values of the new answer, and `submitted_at` stays.
- The same holds when the first answer is still waiting in the write queue: one row is stored, with the last answer
  and its own score and time, and both messages are acked.
- Given the participant sends an answer equal to the stored one, then the ack is `{ "ok": true }` and `score`,
  `response_ms` and `updated_at` stay as they were.
- Negative: given a scored type with `allowAnswerChange: false`, when a participant sends a second answer, then the
  ack is `already_answered` and the first `payload`, `score` and `response_ms` stay.
- Negative: given storing the changed answer fails, then the earlier `payload`, `score` and `response_ms` all stay
  and the changed answer gets no ack, as today.
- Negative: given the first answer is still waiting in the write queue when it is changed, and storing the replaced
  row fails, then nothing is stored or counted and neither message is acked, as today. The participant can answer
  again while the slide is open.

### AC-5: Answer time and scores survive a restart

- Given a scored slide with a time limit is open, when the server restarts and a participant answers before the
  deadline, then `elapsedMs` counts from the original opening, including the time the server was down.
- Given answers stored before the restart, when the server has restarted, then their `score` and `response_ms` are
  unchanged and `score` is not called for them again.
- Negative: given the deadline passed while the server was down, when a participant answers after the restart, then
  the ack is `answers_closed` and nothing is stored.

### AC-6: Feedback gets the stored score

- Given a type that defines `feedback`, when a participant who answered is sent `feedback`, then it was built with
  `feedback(config, response, { score })`, where `score` is the value stored with that participant's answer. This
  holds at the reveal, when the host returns to the revealed slide, when the participant connects in phase
  `results`, and after a restart.
- The score is read from the database and never computed again for feedback.
- Given no score is stored (a type without `score`, or an answer stored before this change), then `score` is
  `null`.
- Negative: given a participant who did not answer, when the host reveals, then they get no `feedback`.
- Negative: given `feedback` throws for one participant, when the host reveals, then only that participant gets no
  feedback and the failure is logged, as today.

### AC-7: The migration keeps existing data

- Given a database at migration `0004_flashy_bulldozer` with stored answers, when the new server version starts,
  then exactly one new migration adds the nullable integer column `responses.response_ms`, every existing value is
  unchanged and `response_ms` is `null` in existing rows.
- Given an empty database, when the server starts, then `responses` has the column.
- Given a session that was active before the update, when the server starts, then it is restored and takes answers.
- Negative: given an answer stored before the update on a scored slide, when the server starts, then it is not
  scored afterwards: `score` and `response_ms` stay `null`.

### AC-8: Types without the new members behave as before

- Given a type without `acceptsResponse` and `score`, when a participant answers, then acks, `counts`, `results` and
  `feedback` are as before, and `score` and `response_ms` are `null`.
- Given a type whose `feedback` takes two arguments, then it compiles and works without a change.
- Given a `content` slide, when a participant answers, then the ack is `answers_closed`, as before.
- Negative: given a type that defines only one of `acceptsResponse` and `score`, when a participant answers, then
  only that member's behavior applies.
- The existing live tests pass; only assertions that list the full `responses` row or table columns are extended
  with `response_ms`.

### AC-9: A shared-only change selects tests

- Given a change to a source file under `packages/shared/src` only, when the `integration` and `frontend` suites run
  with `--scope impacted`, then each selects and runs the tests that depend on that file.
- Given a change under `apps/server/src` or `apps/web/src`, then the tests selected are the same as before.
- Negative: given a change to documentation only, then no tests are selected, as before.

### Authorization, validation and logging (all AC)

- No permission changes. Only an active participant of the session can answer: a host or display gets `forbidden`,
  and a removed participant gets `forbidden` and is disconnected. In each case `score` is not called (AC-2).
- Input checks stay in place: the strict `respond` schema, then the type's response schema, then `acceptsResponse`.
- No log line contains an answer, a score, an answer time, a nickname or an error message text.

## Contract Examples

No new route, event or error code. The socket message and acks keep their shape:

```json
{
  "respond": { "slideId": "slide-1", "payload": { "choice": 1 } },
  "ackAccepted": { "ok": true },
  "ackRefused": { "ok": false, "error": "invalid_response" }
}
```

The stored part of an answer to a 20000 ms slide, received 5000 ms after the opening. The score is the test type's
own value; `response_ms` is `null` without a time limit:

```json
{ "payload": { "choice": 1 }, "score": 875, "response_ms": 5000 }
```

## BDD Scenarios

### Slide check, score and time (AC-1 to AC-4)

```gherkin
Feature: Scored answers

  Scenario: AC-1 A well-formed answer the slide does not accept is refused
    Given an open slide whose type accepts only choices listed in its config
    When a participant sends a well-formed answer with an unlisted choice
    Then the ack is "invalid_response"
    And no response row, counts or results change
    When the participant sends a listed choice
    Then the ack is ok

  Scenario: AC-1 A refused answer is invalid_response on a closed slide
    Given a closed slide with a stored answer of the participant
    When the participant sends an answer that acceptsResponse refuses
    Then the ack is "invalid_response"
    And the stored answer is unchanged

  Scenario: AC-1 A schema failure never reaches the slide check
    Given an open slide whose type defines acceptsResponse
    When a participant sends an answer that fails the response schema
    Then the ack is "invalid_response"
    And acceptsResponse is not called

  Scenario: AC-1 A throwing slide check refuses the answer and is logged once
    Given an open slide whose acceptsResponse throws
    When a participant sends a well-formed answer
    Then the ack is "invalid_response"
    And nothing is stored or counted
    And one error is logged with ids and the error name, without the answer or the message text

  Scenario Outline: AC-2 The score is stored with the answer
    Given an open slide whose score returns <score>
    When a participant's answer is accepted
    Then the row holds the answer and score <score> when the ack arrives
    And the ack is exactly { "ok": true }
    And no state or feedback is sent

    Examples:
      | score |
      | 875   |
      | 0     |

  Scenario Outline: AC-2 A refused answer is never scored
    Given a scored slide and a sender or slide in the situation "<situation>"
    When the answer is sent
    Then the ack is "<error>"
    And score is not called and no stored score changes

    Examples:
      | situation                            | error             |
      | the sender is a host                 | forbidden         |
      | the sender is a display              | forbidden         |
      | the sender is a removed participant  | forbidden         |
      | the session has ended                | session_ended     |
      | the slide is not the current one     | not_current_slide |
      | the answer fails the response schema | invalid_response  |
      | acceptsResponse returns false        | invalid_response  |
      | a second answer is not allowed       | already_answered  |
      | the slide is closed                  | answers_closed    |

  Scenario Outline: AC-2 A failing score refuses only that answer
    Given an open scored slide whose type fails for Ada because "<failure>"
    When Ada and Grace send answers
    Then Ada's ack is "invalid_response" and nothing of hers is stored or counted
    And one error is logged with ids and the error name
    And Grace's answer is stored with its score

    Examples:
      | failure            |
      | score throws       |
      | score returns NaN  |
      | score returns 1.5  |

  Scenario: AC-2 A throwing time limit refuses the answer before scoring
    Given an open scored slide whose timeLimitMs throws after the slide was opened
    When a participant sends an answer
    Then the ack is "invalid_response"
    And nothing is stored or counted, and one error is logged
    And score is not called

  Scenario: AC-2 A type without score is not timed
    Given an open slide whose type has a time limit and no score
    When a participant's answer is accepted
    Then timeLimitMs is not called for the answer

  Scenario Outline: AC-3 The server measures the answer time
    Given a scored slide with a limit of 20000 ms
    When the server receives an answer <offset> ms after the opening
    Then score gets elapsedMs <elapsed> and limitMs 20000
    And response_ms is <elapsed>

    Examples:
      | offset | elapsed |
      | -1000  | 0       |
      | 0      | 0       |
      | 5000   | 5000    |
      | 19999  | 19999   |

  Scenario: AC-3 An answer at the deadline is refused
    Given a scored slide with a limit of 20000 ms
    When the server receives an answer exactly at the deadline
    Then the ack is "answers_closed" and nothing is stored

  Scenario: AC-3 Leaving and returning does not restart the time
    Given the host left an open scored slide and returned before its deadline
    When a participant answers
    Then elapsedMs counts from the first opening

  Scenario: AC-3 A slide without a time limit has no answer time
    Given an open scored slide without a time limit
    When a participant's answer is accepted
    Then score gets elapsedMs 0 and limitMs null
    And the score is stored and response_ms is null

  Scenario Outline: AC-3 A client cannot send its own time or score
    Given an open scored slide
    When a participant sends respond with the extra key "<key>"
    Then the ack is "invalid_response" and nothing is stored or counted

    Examples:
      | key       |
      | elapsedMs |
      | score     |

  Scenario: AC-4 A changed answer replaces everything but the first submission time
    Given a scored type that allows changes and a stored answer
    When the participant sends a different answer while the slide is open
    Then payload, score, response_ms and updated_at are those of the new answer
    And submitted_at is unchanged

  Scenario: AC-4 A change of a waiting answer stores one row
    Given a scored type that allows changes and an answer still in the write queue
    When the participant sends a different answer
    Then one row is stored with the last answer, its score and its time
    And both messages are acked

  Scenario: AC-4 An equal answer changes nothing
    Given a scored type that allows changes and a stored answer
    When the participant sends an equal answer later
    Then the ack is ok
    And score, response_ms and updated_at are unchanged

  Scenario: AC-4 A second answer is refused when changes are not allowed
    Given a scored type that does not allow changes and a stored answer
    When the participant sends a second answer
    Then the ack is "already_answered"
    And payload, score and response_ms are unchanged

  Scenario: AC-4 A failed write of a change keeps the earlier answer whole
    Given a stored scored answer and a database that fails the update
    When the participant sends a different answer
    Then payload, score and response_ms are unchanged
    And the changed answer gets no ack

  Scenario: AC-4 A failed write of a replaced waiting answer stores nothing
    Given a waiting scored answer that was changed and a database that fails the insert
    When the queue is written
    Then nothing is stored or counted and neither message is acked
    When the database works again and the participant answers while the slide is open
    Then the ack is ok
```

### Restart, feedback, migration and compatibility (AC-5 to AC-8)

```gherkin
Feature: Stored scores and answer times

  Scenario: AC-5 The answer time includes the server's downtime
    Given an open scored slide with a time limit
    When the server restarts and a participant answers before the deadline
    Then response_ms counts from the original opening

  Scenario: AC-5 Stored answers are not scored again after a restart
    Given stored answers with score and response_ms
    When the server has restarted
    Then both values are unchanged and score was not called

  Scenario: AC-5 The deadline passed while the server was down
    Given an open scored slide whose deadline passes while the server is down
    When a participant answers after the restart
    Then the ack is "answers_closed" and nothing is stored

  Scenario Outline: AC-6 Feedback is built with the stored score
    Given a participant whose answer is stored with a score
    And the stored score was changed in the database so that it differs from what score returns
    When feedback is sent because "<moment>"
    Then feedback was called with the config, the answer and the stored score
    And score was not called for it

    Examples:
      | moment                                        |
      | the host reveals the results                  |
      | the host returns to the revealed slide        |
      | the participant connects in phase results     |
      | the participant reconnects after a restart    |

  Scenario: AC-6 Feedback gets null when no score is stored
    Given a type with feedback and without score, and a stored answer
    When the host reveals
    Then feedback gets a score of null

  Scenario: AC-6 No feedback without an answer
    Given a participant who did not answer
    When the host reveals
    Then that participant gets no feedback

  Scenario: AC-6 One failing feedback costs only that participant
    Given feedback throws for Ada's answer
    When the host reveals
    Then Ada gets no feedback, Grace gets hers, and the failure is logged

  Scenario: AC-7 The update adds one column and keeps the data
    Given a database at 0004_flashy_bulldozer with stored answers
    When the new server version starts
    Then exactly one migration is added
    And every earlier value is unchanged and response_ms is null

  Scenario: AC-7 An empty database gets the column
    Given an empty database
    When the server starts
    Then responses has a nullable integer column response_ms

  Scenario: AC-7 An active session continues after the update
    Given a session that was active at 0004_flashy_bulldozer
    When the new server version starts
    Then the session is restored and accepts an answer

  Scenario: AC-7 An old answer on a scored slide is not scored later
    Given an answer without a score on a scored slide, stored before the update
    When the new server version starts
    Then its score and response_ms stay null

  Scenario: AC-8 A type without the new members is unchanged
    Given a type without acceptsResponse and score, whose feedback takes two arguments
    When a participant answers and the host reveals
    Then acks, counts, results and feedback are as before
    And score and response_ms are null

  Scenario: AC-8 A content slide takes no answers
    Given a content slide
    When a participant answers
    Then the ack is "answers_closed"

  Scenario: AC-8 A type with only acceptsResponse is not scored
    Given a type that defines acceptsResponse and not score
    When a participant sends an accepted answer
    Then it is stored with score and response_ms null

  Scenario: AC-8 A type with only score accepts every answer that fits the schema
    Given a type that defines score and not acceptsResponse
    When a participant sends an answer that fits the schema
    Then it is stored with its score
```

### Test selection (AC-9)

```gherkin
Feature: Impacted tests for shared changes

  Scenario Outline: AC-9 A shared-only change selects dependent tests
    Given a change to packages/shared/src/slides/live.ts only
    When the "<suite>" suite runs with --scope impacted
    Then it runs at least one test, and every test it runs depends on that file

    Examples:
      | suite       |
      | integration |
      | frontend    |

  Scenario Outline: AC-9 An app change selects the same tests as before
    Given a change to one source file under "<path>"
    When its suite runs with --scope impacted
    Then the selected test files equal those selected before this story

    Examples:
      | path            |
      | apps/server/src |
      | apps/web/src    |

  Scenario: AC-9 A documentation change selects nothing
    Given a change to README.md only
    When the integration and frontend suites run with --scope impacted
    Then each reports 0 selected
```

## Test Awareness Matrix

| Category | Applicable? | What to test | Why | Watch out for |
| --- | --- | --- | --- | --- |
| **Unit Tests (Backend)** | Required | Refusal, throwing members, score validity, time boundaries, clamping, change of stored and waiting answers, feedback argument, one-member types (`session-responses.test.ts`); optional members and two-argument `feedback` (`packages/shared/src/slides/live.test.ts`) | AC-1 to AC-4, AC-6, AC-8 | `answeringType` in `apps/server/test/fixtures/slide-types.ts` needs options for the new members. Its `timeLimitMs` must be replaceable to throw only after the opening, because opening a slide calls it too |
| **Unit Tests (Frontend)** | Not Applicable | No web source changes; existing tests are run by AC-9 | AC-9 | The frontend suite must still pass if its test config changes |
| **API Integration Tests** | Required | Socket flows for each ack, row content on ack, write failures, restart, migration from `0004_flashy_bulldozer`, active session after the update | AC-1 to AC-8 | Use `holdAnswers` and `failAnswerWrites` (`UPDATE` for a stored answer, `INSERT` for a waiting one). Use a frozen clock for boundaries. The restart specs run the server as a child process with the fixture types (`server-child.ts`), so a spy in the test cannot see its `score` calls: change the stored score and check that it stays |
| **Test tooling check** | Recommended | Manual recorded run, not an automated test (ASSUMPTION-9): record the selected test files for one `apps/server/src` and one `apps/web/src` change before any suite or Vitest config changes, then run both suites with `--scope impacted` on a shared-only change and on the same app changes, and compare. Record the result in the story's review | AC-9 | See "AC-9 findings"; "0 selected" and "no impacted tests found" both exit 0, so check the count, not the exit code |
| **E2E / Playwright Tests** | Not Applicable | No shipped slide type uses the engine part yet; story 106 covers journeys | — | — |
| **Accessibility (WCAG 2.1 AA)** | Not Applicable | No UI | — | — |
| **Translations / i18n** | Not Applicable | No user-facing text and no new error code | — | — |
| **Role-Based / Authorization** | Required | Integration: host, display and removed participant get `forbidden`, the removed one is disconnected, `score` is not called | AC-2, all-AC section | Spy on `score` in the test type; an unchanged row alone does not prove it was not called |
| **Security (OWASP)** | Required | Integration: extra `elapsedMs` and `score` keys refused; log lines of each failure hold no answer, score, time, nickname or message text; the ack holds no score | AC-1, AC-2, AC-3, all-AC section | Throw errors with marker texts, as the existing specs do |

## Codebase Findings

### Live engine

- `SessionResponses.respond` already checks in the approved order: current slide, answering type, schema, earlier
  answer, open and deadline. `acceptsResponse` fits right after the schema; `score` after the open check.
- `acceptsResponse` must not share the schema's `try`: that one drops a `ZodError` without logging, but AC-1 wants
  every throw logged.
- Three places must carry `score` and `response_ms`, or a changed answer keeps old values: `ResponseQueue.accept`
  (copies only `payload` and `updatedAt` to a waiting answer), the `row` function in `writeBatch` (lists fields), and
  `save` in `response-repository.ts` (hard-codes `score: null`; its conflict update sets only `payload` and
  `updated_at`).
- `sendFeedback` reads answers through `answersOf`, which returns payloads only and is also used by
  `SessionRuntime.commit` for `state`. Feedback needs the score; `state` must not get it.
- The existing member `acceptsResponses` (boolean) and the new `acceptsResponse` (function) differ by one letter.
- `deadline` is stored in the session state and `deadline - limitMs` gives the opening, so no opening time has to be
  stored for AC-5.

### Tests that change with the migration

- `session-schema.spec.ts` lists the `responses` columns, and uses the same check after migrating to
  `0004_flashy_bulldozer` only and after all migrations. The first has no `response_ms`.
- `session-responses.test.ts` and `socket-responses.spec.ts` assert full rows.
- `auth-tables.spec.ts` line 333 expects exactly 5 applied migrations and fails with a sixth (ASSUMPTION-7).

### AC-9 findings

Read from the code, not run:

- `integration.json` and `frontend.json` list only their own app in `sourceGlobs`, so a shared-only change passes no
  file to Vitest ("0 selected"). `unit.json` already lists `packages/shared/src`.
- Wider globs alone are not enough. `@synapse/shared` resolves to `packages/shared/dist/index.js` (`exports` in its
  `package.json`; neither app config has an alias). `vitest related` follows imports from the test files, so it
  reaches `dist` files and never `src`. The run would end with "no impacted tests found" and exit 0.
- Something must also connect `src` to the tests, for example a test-only alias from `@synapse/shared` to
  `packages/shared/src/index.ts` in `apps/server/vitest.integration.config.ts` and in the `test` block of
  `apps/web/vite.config.ts`. The production build must keep using the package as today.
- `runners/vitest.mjs` comes from the ADLC module, while the suite files are user-owned. A change to the runner can
  be lost in a framework update.
- With an alias to `index.ts`, every test that imports `@synapse/shared` at run time depends on every module that
  `index.ts` loads, so a shared change selects many tests. Check the run against the 600 s suite timeout.

## Assumptions

- **ASSUMPTION-1** (AC-2, which numbers are integers): an integer is what `Number.isInteger` accepts. Negative
  integers are stored; the engine sets no range, because the slide type owns its points.
- **ASSUMPTION-2** (AC-2, error name for a non-integer score): nothing was thrown, so the engine makes its own error;
  its name is logged and the returned value is not.
- **ASSUMPTION-3** (AC-1, AC-2, log event names): new events follow the `live_response_*` pattern of
  `live_response_schema_failed`. The existing info line `live_response` for a refusal stays, so "one error" counts
  error-level lines only.
- **ASSUMPTION-4** (AC-1, "as the schema parsed it"): the members get the parsed answer after the existing plain-JSON
  step, the same value that is stored and given to the aggregator.
- **ASSUMPTION-5** (AC-3, no time limit): a scored type without a `timeLimitMs` member counts as one that returns
  `null`. An open slide without a deadline is treated the same way.
- **ASSUMPTION-6** (AC-2, `rate_limited` is not in the list): a rate-limited message is refused before it is read, so
  it is not scored either.
- **ASSUMPTION-7** (AC-8, tests outside the live folder): the limit on changed assertions is for the live tests. The
  migration count in `auth-tables.spec.ts` may go from 5 to 6, because AC-7 requires one more migration.
- **ASSUMPTION-8** (AC-9, "depend on that file"): dependency means run-time imports, as `vitest related` finds them.
  A shared file that holds only types has no run-time dependents; the build checks it.
- **ASSUMPTION-9** (AC-9, how it is proven): the check is a recorded run of the test runner, not a new automated test
  of the runner, because the runner scripts have no suite in this repository.

## Open Questions

None. No approved criterion conflicts with the current code.

## Discovered Requirements

- **Unit suite and shared changes** (out of scope, AC-9 names only `integration` and `frontend`): the `unit` suite
  passes shared files to Vitest, but the server's unit tests also import shared from `dist`. A shared-only change
  therefore selects the shared package's own tests and not the server's unit tests. Suggested criterion: given a
  change under `packages/shared/src` only, when the `unit` suite runs with `--scope impacted`, then the server unit
  tests that depend on the file run too.

## Tracker Verdict

**Not needed** (approved AC mode; criteria unchanged).
