# Requirements: 106 — Quiz journeys, load check and docs

Approved AC mode: the acceptance criteria are copied verbatim from the tracker story. Everything else is derived from
them and from the code on `main` after #104 and #105. The existing tests were read, not run, for this analysis.

**Tracker verdict**: Not needed.

## Story

- **Type**: test and docs. No production code, route, permission or UI text changes.
- **Actors**: host (signed in, `session.run`, host of the session), participant (join code), display (display link).
- **Predecessor**: #105 (closed). **Successor**: #109, poll journeys and docs; polls are out of scope here.

## Requirements

| ID | Requirement | Priority | AC |
| --- | --- | --- | --- |
| REQ-QUIZ-001 | The E2E suite shall prove a whole quiz from the presenter view and from the remote | Must | AC-1 |
| REQ-QUIZ-002 | The E2E suite shall prove that an answer and its result survive a reload and a lost connection | Must | AC-2 |
| REQ-QUIZ-003 | The E2E suite shall prove that a question and a leaderboard survive a server restart | Must | AC-3 |
| REQ-QUIZ-004 | The E2E suite shall hold fit and axe checks for every quiz view at 320 px | Must | AC-4 |
| REQ-QUIZ-005 | The integration suite shall prove that 500 answers within 2 seconds are stored and scored | Must | AC-5 |
| REQ-QUIZ-006 | The integration suite shall prove that no `correct` key reaches a phone or display before the reveal | Must | AC-6 |
| REQ-QUIZ-007 | README and decisions shall describe the quiz as merged | Must | AC-7 |

## Acceptance Criteria

"Points in range" means 500 to 1000, because the exact points depend on the time of the tap.

### AC-1: Whole quiz, from the presenter view and from the remote

- Given a signed-in host, when they author a presentation in the editor with a one-answer and a several-answer question,
  start it, and run it from the presenter view while Ada, Grace and Linus take part on their phones, then:

  | Step | Checked |
  | --- | --- |
  | Question 1: Ada and Grace right, Linus wrong | Each phone shows "Answer received"; the big screen shows "Answered: 3" |
  | Reveal 1 | Ada and Grace see "Correct" with points in range, Linus "Not correct" and "0 points" |
  | Leaderboard | Host's big screen and display link show the same three entries in the same order; Linus is last with 0 |
  | Question 2: Ada right, Grace picks only one of two correct options, Linus does not answer | "Answered: 2" |
  | Reveal 2 | Ada "Correct"; Grace "Not correct" and "0 points"; Linus "You did not answer" |
  | Podium | Ada, Grace, Linus with ranks 1, 2 and 3 on both big screens |

- After reveal 2, each phone's total is the sum of the points it showed, and equals its podium entry; its rank does too.
- Given a quiz made through the API, when the host runs it from the remote on a 320 by 568 px phone, from "Start" through
  answers, reveal, leaderboard, "Next" and podium to "Hide podium", then a phone and the big screen follow each step.
- Negative: given question 1 is not revealed, or question 1 is revealed but question 2 is still to come, then the
  presenter view and remote offer no "Show podium".
- **A failing check looks like**: the named step fails on the text of one page, for example Grace's total differs from
  her podium entry.

### AC-2: Reload and lost connection during an open question

- Given Ada's answer is confirmed and the question is open, when she reloads, then her phone shows "Answer received" and
  her option marked. After the reveal it shows "Correct" with points in range.
- Given Ada's answer is confirmed, when her connection drops, the host reveals meanwhile and her connection returns, then
  her phone shows the result without a reload, and her total equals her leaderboard entry.
- Given Ada reloads after the reveal, then points, total and rank are the same as before.
- Negative: given Grace is disconnected and has not answered, when she taps an option, then "Your answer was not sent. Try
  again." shows and the big screen stays at "Answered: 1" (Ada). After the connection returns, she can answer while the
  question is open, and then "Answered: 2" shows.
- **A failing check looks like**: no "Answer received" after the reload, or a total that differs from the leaderboard.

### AC-3: Server restart

- Given an open question with a 120 second limit, a confirmed answer from Ada and none from Grace, when the server process
  is stopped and started again on the same address, database and settings, then without a reload the presenter view, big
  screen and both phones show "Reconnecting..." and then the open question again.
- Then Ada still sees "Answer received", Grace can answer, and the big screen shows "Answered: 2". After the reveal both
  see their result, and their totals equal their leaderboard entries.
- Given the leaderboard is shown, when the server restarts, then the big screen shows the same entries, ranks and totals,
  each phone shows the same total and rank, and the host can hide the leaderboard.
- The restart affects no other test: these tests start and stop a server of their own.
- Negative: given the server is down, when Grace taps an option, then "Your answer was not sent. Try again." shows. After the
  restart "Answered: 1" shows until she answers again.
- **A failing check looks like**: a page stays on "Reconnecting...", Ada's confirmation is gone, or an entry differs from the
  one noted before the restart. A server that does not start fails the test with its output.

### AC-4: Phones at 320 px

- Given the finished feature, when the E2E suite runs, then it holds passing checks at 320 px for all of these, and this
  story adds only what is missing:

  | View at 320 px | Fit and axe in both themes |
  | --- | --- |
  | Phone: open, alert, received, reveal | #103 AC-9 |
  | Phone: result with total and rank | #105 AC-8 |
  | Remote: quiz slide | #103 AC-9 for fit. Its axe check is not named there; add it when missing |
  | Remote: standings buttons | #105 AC-8 |

- Leaderboard and podium lists show on the big screen only, so a phone shows the participant's total and rank instead
  (ASSUMPTION-9). #105 AC-8 checks that both lists fit and pass axe at 1920 by 1080, in both themes; that check must
  exist and pass too.
- Negative: given a view that scrolls sideways or has an axe violation, then the suite fails; no rule or view is excluded
  to pass.
- **A failing check looks like**: the axe rule and element, or the measured width, for the named view and theme.

### AC-5: 500 participants answer within 2 seconds

- Given a live session on the production quiz type, on a database file, with a host and 500 participants connected through
  real sockets, when all 500 answer once and the server receives the answers within 2 seconds, then:
  - all 500 acks are `{ "ok": true }`;
  - the database holds exactly 500 answers for the slide, one per participant, each with that participant's option;
  - every right answer has the score `round(1000 - 500 * response_ms / limitMs)` for its stored `response_ms`, and every
    wrong one 0;
  - the host's last `results` say 500 answered, with the right count per option;
  - no error is logged.
- Right and wrong answers are mixed. All 500 sockets are connected and have received the open question before the first
  answer is sent, so joining and connecting are not part of the 2 seconds.
- "Within 2 seconds" is checked as the difference between the first and last stored `submitted_at`, so the check cannot
  pass with a slower load. This spread depends on the machine, so it is checked and reported separately from the answers.
- Negative: given all 500 answers are stored, when 10 of these participants send another option, then each ack is
  `already_answered`, and the 500 stored answers and scores are unchanged.
- The check sets no limit for the time to an ack; #43 measures latency. It runs in the `integration` suite, in CI on both
  Node versions.
- **A failing check looks like**: for the answers, the number of refused or missing acks with their error codes, or a row
  count other than 500. For the load, "spread {n} ms, at most 2000 ms", which says that the load was too slow and not that
  an answer was lost.

### AC-6: No `correct` before the reveal

- Given a session with a content slide before each of two questions and a leaderboard in between, when every message to a
  participant who answers, one who does not, and a display is recorded from the lobby on, then no message sent in these
  situations has a key `correct` at any depth:
  - in the lobby;
  - on a content slide (phase `idle`), before the first question and between the two;
  - on a question in phase `open` or `closed`.
- This includes acks, `results`, `standings` and messages after a reconnect, a return to an unrevealed question, and a
  server restart.
- The same holds for the HTTP answers these roles get: code lookup, join and display link exchange.
- The check looks for the key, not the word, so a question text with "correct" does not fail it.
- Negative (proof that the check can fail): the same search finds `correct` in the messages of phase `results`, and in the
  host's `state` while the question is open.
- The host's own big-screen window gets the full config by design. #103 AC-6 checks that it shows nothing early.
- **A failing check looks like**: the role, event, phase and path of the key, for example
  `display state open config.options.0.correct`.

### AC-7: README and decisions

- Given `README.md`, then it:
  - says that hosts can author and run a quiz with a leaderboard and podium, in place of the outdated description of the
    repository;
  - describes for hosts how points are earned and when leaderboard and podium can be shown;
  - names in "Adding a slide type" the live definition and live views, the optional `acceptsResponse`, `score` and
    `feedback`, and that a type with `score` takes part in standings; and describes `onChange` as #101 left it.
- Given `decisions.md`, then a dated entry records, with reasons:
  - 1000 falling in a straight line to 500 points at the time limit; the exact set only, no partial credit; server time
    only, so network delay counts;
  - only revealed slides and active participants count; no answer is 0; equal totals share a rank and the next is skipped;
    order within a rank by summed answer time, then nickname;
  - top 5 and top 3, the podium only on the last scored slide, and navigation hides standings;
  - correct options reach phones and displays only at the reveal;
  - `response_ms` in the draft schema.
- Negative: given a statement in these docs that differs from the merged code, then the review fails and the docs are
  corrected. They name no other product, and do not link to `.github/memorybank/features/`, which is not in the repository.
- **A failing check looks like**: a review finding with the line and the code it contradicts, or `npm run lint` failing on
  the format.

### Stability and authorization (all AC)

- Every new E2E test passes `--scope created --repeat 3` with `retries` 0. A host page waits for the ack of a command
  before the next one (`watchCommandAcks`). No fixed waits. A longer timeout needs a stated cause.
- Permissions do not change. Refusals of other roles are tested in #100, #102 and #104.

## Findings in the Current Code

### AC-1 and AC-2

- `e2e/quiz-live.spec.ts` covers a round driven by API commands: answers, closing, reveal, a reload after answers closed
  and a reload after the reveal. `e2e/quiz-authoring.spec.ts` covers authoring one quiz slide and opening it on a phone.
  `e2e/standings.spec.ts` states that it holds no full journey.
- **Missing**: all AC-1 journeys (points against totals and podium, three participants, the remote run, the "Show podium"
  negatives) and the AC-2 cases: a reload in phase `open`, a reveal while disconnected, total and rank after a reload,
  and the big screen count after an answer that was not sent.
- Reusable: `presentThroughUi`, `hostSession`, `watchCommandAcks`, `joinThroughUi`, `prepareVenue`,
  `openBigScreenWindow`, `seedQuizDeck` (adds an intro content slide first and sets a 120 second limit).
- `goOffline`, `goOnline` and the quiz locators are local to `quiz-live.spec.ts`; move them to `e2e/support/` to share.
- `watchCommandAcks` cannot be combined with `tapLiveSocket` on one page.

### AC-3

- The shared E2E server is started once by `webServer` in `e2e/playwright.config.ts` (`npm start -w apps/server`, a free
  port, a temporary data folder). It must not be restarted.
- A per-test server exists: the `ownServer` fixture (`e2e/support/own-server.ts`) runs the built `dist/index.js` on its
  own port, database and data folder. `start()` after `stop()` reuses all of them, and a failed start rejects with the
  server's output. `e2e/live-restart.spec.ts` proves a restart with content slides.
- **Missing**: restart with an open question, and with the leaderboard shown. No new server helper is needed.
- `stop()` is a kill on Windows and `SIGTERM` elsewhere. Both are safe here: an answer is acknowledged only once stored.
- Reconnect tries are up to 5 seconds apart, so `live-restart.spec.ts` waits up to 20 seconds; the same stated cause
  applies here.

### AC-4

| View | Existing check | Missing |
| --- | --- | --- |
| Phone: open, alert, received, reveal | `quiz-live.spec.ts`, "a 320 px phone and remote keep the longest texts...", `expectFitsPhone` in each state, one-answer and several-answer | Nothing |
| Phone: result with total and rank | `standings.spec.ts`, "a 320 px remote and phone fit the standings buttons and result", `expectPhoneReady` | Nothing |
| Remote: quiz slide | Same `quiz-live.spec.ts` test: `expectAccessibleState(remote)` when open and after the reveal, so axe is there too | Nothing |
| Remote: standings buttons | Same `standings.spec.ts` test: both "Show" buttons, and with the leaderboard shown | The state with the podium shown ("Hide podium"), see ASSUMPTION-6 |
| Big screen lists at 1920 by 1080 | `standings.spec.ts`, "the big screen shows five widest entries...", `expectBigScreenState` for both views | Nothing |

All of these use `allAxeRules`, in both themes, with no excluded element.

### AC-5

- Feasible in the `integration` suite. `createWorld` (`restart-spec-support.ts`) runs the real `startServer` on a database
  file with real sockets. Its `start()` defaults to the fixture registry, so pass the production `slideRegistry`.
- The participant limit is 500 by default and the test environment does not lower it. The host does not count.
- The load script of #43 (`e2e/load/`) already handled 500 sockets with a spread of 1505 ms, of which 1500 ms was its own
  pacing. It uses its own slide type and a separate process, so it does not replace this test.
- `standings-load.spec.ts` seeds its 500 players in the database; it opens no 500 sockets.
- Risks for the test author: clients and server share one process (about 1000 open sockets) and other spec files run in
  parallel, so connect in small groups and give the test a longer timeout with that cause. `TestClient.answer` has no
  timeout, and the server sends no ack for an answer it cannot store, so bound the wait to report missing acks.
- `already_answered` is decided before the check for closed answers, so the negative case does not depend on the timer.

### AC-6

- `socket-quiz.spec.ts` searches for the word `correct` in phases `open` and `closed`, after a reconnect and after a
  return. **Missing**: lobby, content slides, a leaderboard in between, restart, HTTP answers, a search by key, and the
  proof that the search can fail.
- The code agrees with the AC: `roleConfig` in `packages/shared/src/slides/quiz.ts` adds `correct` in phase `results` only,
  and `feedback` (which has `correct`) is sent in phase `results` only.
- In a real `state` the key sits at `slide.config.options.0.correct`; the path in the AC is an example.

### AC-7

`README.md` lines that contradict the code:

- Lines 6 to 9: "the only slide type so far is `content`; quiz and poll slides are not built yet". Polls are still not
  built.
- Line 146: names only `content` as the example to follow.
- Line 167: `EditorPanel` "reports changes as text values". Since #101 `onChange(name, value)` takes a top-level config
  field and any new JSON value, never a mutated one (`defineSlideEditor.ts`).
- Lines 171 to 173: `fields` is described as text fields with maximum lengths. It is now keyed by config path (`*` for a
  list position), with a number, a text rule or `null`; `titleLabels` is not named.
- Lines 197 to 221: the interface and table lack `acceptsResponse` and `score`, and `feedback` lacks its third parameter
  `{ score }`.
- Lines 236 to 256: the example uses `quiz-choice` and "The quiz names above are only an illustration"; the real type is
  `quiz`. `Remote`, `answerable` and the `Audience` props `sentAnswer`, `answerRefused` and `standing` are missing.
- No text for hosts on points, leaderboard or podium.

`decisions.md`:

- No quiz entry. The `responses` line of the draft schema lacks `response_ms`.
- The rules in AC-7 match the code: `quiz.ts` (score), `standings.ts` (ranks, `LEADERBOARD_SIZE` 5, `PODIUM_SIZE` 3, podium
  only with no later scored slide), `state-machine.ts` (navigation sets `hidden`) and `response-repository.ts` (active
  participants, summed `response_ms`).
- Both views also need the current scored slide to be revealed; the docs must say so.

## BDD Scenarios

```gherkin
Feature: Quiz proven end to end

  Scenario: AC-1 A host authors a quiz and runs it from the presenter view
    Given a signed-in host who authored a one-answer and a several-answer question in the editor
    And Ada, Grace and Linus have joined on their phones
    When the host runs both questions, the leaderboard and the podium from the presenter view
    Then each step shows the texts of the AC-1 table on the phones and both big screens
    And each phone's total is the sum of its points and equals its podium entry, as does its rank

  Scenario: AC-1 A host runs a quiz from the remote
    Given a quiz made through the API and the remote on a 320 by 568 px phone
    When the host goes from "Start" to "Hide podium" on the remote
    Then a phone and the big screen follow each step

  Scenario Outline: AC-1 The podium is not offered too early
    Given a quiz of two questions where <situation>
    When the host looks at the presenter view and the remote
    Then neither offers "Show podium"

    Examples:
      | situation                                             |
      | question 1 is not revealed                            |
      | question 1 is revealed and question 2 is still to come |

  Scenario: AC-2 A reload keeps a confirmed answer
    Given Ada's answer is confirmed and the question is open
    When she reloads her phone
    Then it shows "Answer received" with her option marked
    And after the reveal it shows "Correct" with 500 to 1000 points

  Scenario: AC-2 The reveal happens while a phone is disconnected
    Given Ada's answer is confirmed and her connection has dropped
    When the host reveals the results and her connection returns
    Then her phone shows the result without a reload
    And her total equals her leaderboard entry

  Scenario: AC-2 A reload after the reveal changes nothing
    Given the results are revealed and Ada's phone shows points, total and rank
    When she reloads her phone
    Then the points, total and rank are the same

  Scenario: AC-2 An answer while disconnected is not sent
    Given Ada has answered and Grace is disconnected without an answer
    When Grace taps an option
    Then her phone shows "Your answer was not sent. Try again."
    And the big screen stays at "Answered: 1"
    And after her connection returns she can answer and the big screen shows "Answered: 2"

  Scenario: AC-3 An open question survives a server restart
    Given an open question with a 120 second limit on a server of the test's own
    And a confirmed answer from Ada and none from Grace
    When the server stops and starts again on the same address, database and settings
    Then every page shows "Reconnecting..." and then the open question, without a reload
    And Ada sees "Answer received", Grace can answer and the big screen shows "Answered: 2"
    And after the reveal both totals equal their leaderboard entries

  Scenario: AC-3 A shown leaderboard survives a server restart
    Given the leaderboard is shown on a server of the test's own
    When the server restarts
    Then the big screen shows the same entries, ranks and totals
    And each phone shows the same total and rank
    And the host can hide the leaderboard

  Scenario: AC-3 An answer while the server is down is not sent
    Given an open question with an answer from Ada, and the server is stopped
    When Grace taps an option
    Then her phone shows "Your answer was not sent. Try again."
    And after the restart the big screen shows "Answered: 1" until she answers again

  Scenario: AC-4 Every quiz view fits a 320 px phone
    Given the views of the AC-4 table at 320 px
    When the E2E suite checks them in the light and the dark theme
    Then none scrolls sideways and none has an axe violation

  Scenario: AC-4 A view that does not fit fails the suite
    Given a view that scrolls sideways or has an axe violation
    When the E2E suite checks it
    Then the suite fails and names the element or the axe rule
```

```gherkin
Feature: Quiz under load and without early answers

  Scenario: AC-5 500 answers within 2 seconds are stored and scored
    Given a host and 500 participants connected through real sockets who have received the open question
    When all 500 answer once with a mix of right and wrong options
    Then all 500 acks are ok
    And the database holds one answer per participant with their option and the score of its response_ms
    And the host's last results say 500 answered with the right count per option
    And no error is logged

  Scenario: AC-5 The load was fast enough
    Given the 500 stored answers
    When the first and last submitted_at are compared
    Then they are at most 2000 ms apart

  Scenario: AC-5 A second answer is refused
    Given all 500 answers are stored
    When 10 of the participants send another option
    Then each ack is "already_answered"
    And the 500 stored answers and scores are unchanged

  Scenario: AC-6 No correct key reaches a phone or display before the reveal
    Given every message to an answering participant, a silent participant and a display is recorded from the lobby on
    When the session runs through content slides, two questions, a leaderboard, a return, reconnects and a restart
    Then no message in the lobby, on a content slide or in phase open or closed has a key "correct"
    And neither do the answers to the code lookup, the join and the display link exchange

  Scenario: AC-6 The search can find the key
    Given the same recorded session
    When the search runs on the messages of phase results and on the host's state of an open question
    Then it finds the key "correct"
```

```gherkin
Feature: Quiz documentation

  Scenario: AC-7 The docs describe the merged quiz
    Given README.md and decisions.md
    When a reviewer compares each statement of the AC-7 list with the merged code
    Then every item is there and none contradicts the code

  Scenario: AC-7 A wrong statement fails the review
    Given a statement that differs from the merged code
    When the docs are reviewed
    Then the review names the line and the code, and the docs are corrected
```

## Test Awareness Matrix

| Category | Applicable? | What to test, why, and what to watch out for |
| --- | --- | --- |
| Unit Tests (Backend) | Not Applicable | No production code changes. A small helper such as the key search is proven by the AC-6 negative |
| Unit Tests (Frontend) | Not Applicable | No production code changes |
| API Integration Tests | Required | Integration level. AC-5: 500 answers, spread, second answers. AC-6: key search over all phases, reconnect, restart and HTTP. Watch out for the fixture registry default of `createWorld`, missing acks without a timeout, and a separate assertion for the spread |
| E2E / Playwright Tests | Required | E2E level. AC-1 two journeys and the podium negatives; AC-2 reload and lost connection; AC-3 two restarts on `ownServer`. Watch out for command acks, the 20 second default limit in the editor, and "Previous"/"Next" over the intro slide |
| Accessibility (WCAG 2.1 AA) | Required | E2E level. AC-4: keep the existing 320 px and 1920 by 1080 checks; add the remote with the podium shown. Keyboard-only answering and showing standings are covered by `quiz-live.spec.ts` and `standings.spec.ts`. Do not exclude a rule or element |
| Translations / i18n | Not Applicable | No UI text changes. The journeys assert the English texts of `en.ts` |
| Role-Based / Authorization | Not Applicable | Permissions do not change; refusals are tested in #100, #102 and #104. AC-6 covers what each role may see |
| Security (OWASP) | Required | Integration level. AC-6: no early disclosure of the correct options, by key at any depth. Watch out for messages after a reconnect or restart |
| Docs review and format | Recommended | AC-7: manual review of each statement against the code; `npm run lint` checks the format |

## Assumptions

- **ASSUMPTION-1** (AC-1, time limit): the editor's default is 20 seconds, which a slow run can use up. The journey sets
  120 seconds for both questions in the editor.
- **ASSUMPTION-2** (AC-1, order): Ada and Grace may be first or second after question 1, depending on the taps. The
  leaderboard check compares both screens with each other and with the phones, and fixes only Linus's place.
- **ASSUMPTION-3** (AC-1, remote deck): the quiz comes from `seedQuizDeck` with two questions, so the run has one extra
  "Next" over the intro slide.
- **ASSUMPTION-4** (AC-1, AC-3, "the big screen"): where the AC names one big screen, checking the host's window or the
  display link is enough; where it says both, both are checked.
- **ASSUMPTION-5** (AC-3, stop): `ownServer.stop()` counts as "stopped", also on Windows, where it is a kill.
- **ASSUMPTION-6** (AC-4, "standings buttons"): "Hide podium" is one of them, and no 320 px check covers that state. The
  AC-1 remote journey adds `expectPhoneReady` there. Nothing else is added for AC-4.
- **ASSUMPTION-7** (AC-5, load): the answers are sent without pacing or with pacing well under 2 seconds, on one
  one-answer question. The spread has its own assertion with the message of the AC.
- **ASSUMPTION-8** (AC-6, phase of a message): a message without a phase of its own belongs to the phase of the last
  `state` that client received.
- **ASSUMPTION-9** (AC-4, named in the approved AC): the leaderboard and podium lists show on the big screen only; a phone
  shows its own total and rank. The code agrees: participants get only `{ total, rank, players }`.
- **ASSUMPTION-10** (AC-7, date): the entry carries the UTC date on which it is written and goes on top of `decisions.md`.
- **ASSUMPTION-11** (AC-7, scope of the README): the outdated lines listed under Findings are corrected too, because the
  negative case fails any statement that differs from the code.

## Open Questions

### Blocking

None. No approved criterion contradicts the code.

### Non-blocking

- **Q1**: `CHANGELOG.md` has an empty "Unreleased" section, although the README asks for a line for each change that users
  notice, and the quiz (#100 to #105) is one. Should this story add it? Options: add one line here; leave it to the
  release. Working assumption: leave it out, because the approved AC do not name the file.

## Discovered Requirements

- Changelog entry for the quiz feature, if Q1 is answered with "leave it to the release".
