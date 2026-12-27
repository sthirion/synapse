# Requirements: 98 - A late failed answer can show its error on the next slide

- **Type**: bug, `[frontend]`, effort S
- **Tracker verdict**: Not needed (the acceptance criteria are approved and copied verbatim from `context.md`)
- **Predecessors**: none. **Successors**: #103 (quiz) and #108 (poll), the first slides that take answers.

## Bug Verification

Confirmed by reading `apps/web/src/hooks/useLiveSession.ts`; not reproduced at runtime.

- `onState` clears `answerError` when a `state` with another slide arrives.
- `respond` stores the error when the attempt finishes, if that answer is the latest one. It does not compare
  the answered slide with the current one.
- So a failure that finishes after the new slide arrived sets the error again, and `LivePage` shows it as an
  alert on the new slide. With a lost reply this is up to 10 seconds after the tap (two attempts of 5 seconds).
- A late success is already safe: `accepted` carries its slide id, and an existing test covers it.
- An older answer that fails after a newer one was sent is already ignored (`key === answers.current`). So AC-2,
  AC-3 and the AC-1 negative describe behavior the code already has; only the main case of AC-1 fails today.

No approved criterion conflicts with the current code.

## Terms

- **Answered slide**: the slide on the phone when the participant answered, in any phase.
- **Current slide**: the slide in the last `state` the phone applied.
- **Answer alert**: the `role="alert"` message `LivePage` renders from `answerError`.

## Requirements

```text
REQ-LIVE-001: The system shall show an answer alert only while the answered slide is the current slide.
- Precondition: the participant has joined a live session and answered on a slide
- Actor: participant
- Priority: Must
- Tracker Story: 98
```

## Acceptance Criteria

### AC-1: A late failure is not shown on another slide

Given a participant answered on slide A and the phone has since applied a `state` with slide B, when the answer
to slide A fails, then slide B shows no answer alert and `answerError` stays `null`.

This holds for every way the answer can fail:

- the server refuses it (for example `not_current_slide`)
- both attempts time out
- the connection is lost before the second attempt (`not_connected`)
- the reply cannot be read (`invalid_ack`)

Negative: Given the failure arrived while slide A was still current and its alert is showing, when the phone
applies a `state` with slide B, then the alert is removed (existing behavior).

### AC-2: A failure on the current slide is still shown

Given a participant answered on slide A and slide A is still the current slide, when the answer fails, then the
answer alert shows the existing message for that error. This also holds when:

- the phase of slide A changed after the participant answered (for example from `open` to `closed`)
- slide A was not open when the participant answered: nothing is sent and the alert is the `answers_closed` message
- the phone was disconnected when the participant answered: nothing is sent and the alert is the `not_connected`
  message

Negative: Given slide A is still the current slide, when the answer is accepted, then no answer alert is shown.

### AC-3: A late failure does not disturb answering on the new slide

Given an answer to slide A is still pending and slide B is open and current, when the participant answers slide B
and the answer to slide A then fails, then slide B keeps the state of its own answer: its accepted answer stays
shown, with no answer alert.

Negative: Given the answer to slide B failed and its alert is showing, when the answer to slide A fails later,
then the alert for slide B stays, with its own message.

## UI Decision Matrix

| Answered slide is current | Outcome of the latest answer | Answer alert |
| --- | --- | --- |
| Yes | Accepted | None |
| Yes | Failed | Message for the error; `live.answer.failed` when it has no message of its own |
| No | Accepted | None |
| No | Failed | None |

An answer that is not the latest one never changes the alert (AC-3).

## BDD Scenarios

```gherkin
Feature: Answer alerts belong to the answered slide

  Scenario Outline: A late failure stays off the next slide
    Given a participant answered on slide A
    And the phone has applied a state with slide B
    When the answer to slide A fails with "<failure>"
    Then slide B shows no answer alert

    Examples:
      | failure           |
      | not_current_slide |
      | timeout           |
      | not_connected     |
      | invalid_ack       |

  Scenario: An alert that is showing is removed when the slide changes
    Given the answer to slide A failed and its alert is showing
    When the phone applies a state with slide B
    Then no answer alert is shown

  Scenario: A failure on the current slide is shown
    Given a participant answered on slide A
    And slide A is still the current slide
    When the server refuses the answer with "rate_limited"
    Then the answer alert shows the message for "rate_limited"

  Scenario: A failure is shown after the phase of the same slide changed
    Given a participant answered on slide A while it was open
    And the phone has applied a state with slide A in phase "closed"
    When the server refuses the answer with "answers_closed"
    Then the answer alert shows the message for "answers_closed"

  Scenario: Answering a closed slide still shows an alert
    Given slide A is current and in phase "closed"
    When the participant answers
    Then no answer is sent
    And the answer alert shows the message for "answers_closed"

  Scenario: Answering while disconnected still shows an alert
    Given slide A is current and the phone is disconnected
    When the participant answers
    Then no answer is sent
    And the answer alert shows the message for "not_connected"

  Scenario: An accepted answer on the current slide shows no alert
    Given a participant answered on slide A
    And slide A is still the current slide
    When the server accepts the answer
    Then no answer alert is shown

  Scenario: A late failure leaves the accepted answer of the new slide
    Given the answer to slide A is still pending
    And the participant answered slide B and the server accepted it
    When the answer to slide A fails
    Then slide B still shows its accepted answer
    And no answer alert is shown

  Scenario: A late failure leaves the alert of the new slide
    Given the answer to slide A is still pending
    And the answer to slide B failed with "rate_limited" and its alert is showing
    When the answer to slide A fails with "timeout"
    Then the answer alert still shows the message for "rate_limited"
```

## Test Awareness Matrix

| Category | Applicable? | What to test, why, and what to watch out for |
| --- | --- | --- |
| Unit Tests (Backend) | Not Applicable | No server change. |
| Unit Tests (Frontend) | Required | **What**: in `useLiveSession.test.tsx`, each AC-1 failure after a `state` with `SLIDE_TWO`, a refusal after a phase change on the same slide (AC-2), and the two-slide cases of AC-3. In `LivePage.test.tsx`, one test that no alert is rendered on the new slide. **Why**: AC-1, AC-2, AC-3. **Watch out for**: the main AC-1 tests must fail before the fix; the AC-2 and AC-3 tests guard existing behavior and pass before it. See **Existing Test Coverage**; do not duplicate those tests. Use the fake socket and fake timers. |
| API Integration Tests | Not Applicable | The `respond` event and its acks do not change. |
| E2E / Playwright Tests | Not Applicable | The only shipped slide type, `content`, takes no answers, so a browser cannot reach the bug. Answering journeys, including keyboard use, belong to the quiz and poll stories. No layout change. |
| Accessibility (WCAG 2.1 AA) | Required | **What**: the `LivePage` unit test finds no `role="alert"` element on the new slide. Existing `LivePage` tests find it on the answered slide. **Why**: AC-1 and AC-2; screen readers would read out a stale alert. **Watch out for**: keep the `key` on the alert, so a repeated failure is announced again. |
| Translations / i18n | Not Applicable | No new or changed text. |
| Role-Based / Authorization | Not Applicable | No permission change; only participants answer, through their existing session. |
| Security (OWASP) | Not Applicable | No new input, output or data access. |

### Existing Test Coverage

| Criterion | Already covered in `useLiveSession.test.tsx` | Missing |
| --- | --- | --- |
| AC-1 | Negative: "drops the alert when the slide changes" | All four late failures |
| AC-2 | Refusals, two timeouts, unreadable ack, not open, disconnected, accepted answer | A failure that arrives after a phase change (the existing test changes the phase after the failure) |
| AC-3 | Older and newer answers on the same slide only | Both cases with two slides |

## Assumptions

- **ASSUMPTION-1** (which slide counts as current): the comparison uses the last `state` the phone applied, not
  the host's position. A refusal that overtakes the new `state` shows briefly on slide A, then AC-1's negative
  case removes it.
- **ASSUMPTION-2** (host goes to B and back to A before the failure): slide A is current again, so the alert may
  show. This follows the quiz design: "an answer error is kept only if the answered slide is still current".
- **ASSUMPTION-3** (is the participant told elsewhere?): a late failure is dropped without another message, as
  the issue expects. The "host moved on" text is therefore seen only in the brief case of ASSUMPTION-1.
- **ASSUMPTION-4** (return value of `respond`): it still returns the real failure to its caller; only the shared
  alert changes.
- **ASSUMPTION-5** (retry): the retry rule is unchanged. After a timeout the answer is sent once more, even when
  the slide has changed, unless a newer answer was sent. The server refuses it with `not_current_slide`, which
  AC-1 covers.
- **ASSUMPTION-6** (`sending` after a slide change): out of scope. `sending` stays `true` on slide B while the
  answer to slide A is pending. AC-4 of #103 covers this, and no shipped view uses `sending` today.

## Implementation Note

The answered slide must be recorded in every phase. `openSlideId` is `null` when the slide is not open, so
comparing it with the current slide would hide the `answers_closed` alert that AC-2 keeps.

## Discovered Requirements

None. The `sending` carry-over found during refinement is AC-4 of #103 (see ASSUMPTION-6).

## Open Questions

None.
