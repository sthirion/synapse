# Requirements: 109 — Poll journeys and docs

- **Tracker story**: 109 (E2E tests in `e2e/`, plus `README.md` and `.github/memorybank/decisions.md`; no app code)
- **Mode**: approved AC. **Acceptance Criteria** are copied verbatim from `context.md`; do not reword them.
- **Tracker verdict**: Not needed

## Requirements

| ID | The system shall | Actor | Precondition | Priority | AC |
| --- | --- | --- | --- | --- | --- |
| REQ-POLL-011 | prove authoring and running both kinds of poll with three participants | Host, participants | Signed-in host | Must | AC-1 |
| REQ-POLL-012 | prove that hidden results stay off both big screens until the reveal | Host, participants | `hideResults` on | Must | AC-2 |
| REQ-POLL-013 | prove that a vote survives a reload and a lost connection | Participant | Vote stored | Must | AC-3 |
| REQ-POLL-014 | hold size and accessibility checks for the phone and big screen | All | Built app | Must | AC-4 |
| REQ-POLL-015 | describe polls correctly in the README and the decision log | Host, contributor | Merged #107 and #108 | Must | AC-5 |

## Acceptance Criteria

"Both big screens" are the host's window and the display link. A row such as "A 2, 67%" means that option A shows the
count 2, the percentage 67% and a bar.

### AC-1: Author polls and run them with three participants

- Given a new signed-in host, when they author a presentation in the editor with a single-choice poll (options A and B)
  and a poll with "Allow several choices" on (options C and D), start it, and run it from the presenter view while Ada,
  Grace and Linus take part on their phones, then:

  | Step | Checked |
  | --- | --- |
  | Poll 1: Ada and Grace vote A, Linus votes B | Each phone shows "Vote received"; both big screens show A 2, 67% and B 1, 33%, and "Votes: 3" |
  | Ada changes her vote to B | Only B is marked "Your vote" on her phone; both big screens show A 1, 33% and B 2, 67%, and still "Votes: 3" |
  | Close | Each phone shows "Voting is closed" and its own vote |
  | Reveal | Each phone shows the same rows as the big screens, with its own vote marked "Your vote" |
  | Poll 2: Ada votes C and D, Grace votes D, Linus does not vote | Both big screens show C 1, 50% and D 2, 100%, and "Votes: 2" |
  | Reveal | Ada's phone marks C and D, Grace's marks D, Linus's shows the rows and marks none |

- Negative: given a poll that is `open` or `closed`, when votes are in, then no phone shows a bar, a count per option or a
  percentage.
- Negative: given voting is closed, then the options on the phones cannot be used and the numbers on the big screens stay
  the same.

### AC-2: Hidden results in the browser

- Given a poll with "Hide results until revealed" on, when Ada and Grace vote for A, Linus votes for B, and Ada changes her
  vote to B, then both big screens show the question and both options throughout, and "Votes: 3" from the third vote on, also after Ada's change.
- Negative: from the opening of the poll until the reveal, in phases `open` and `closed`, neither big screen holds a bar, a
  count per option or a percentage, visible or hidden in the page.
- Given the same time, then the presenter view shows A 1, 33% and B 2, 67%.
- Given the host reveals the results, then both big screens and all phones show A 1, 33% and B 2, 67% without a reload.

### AC-3: Reload and lost connection

- Given Ada's vote for A is stored and the poll is open, when she reloads, then her phone shows "Vote received" and A marked
  "Your vote", and "Votes" does not change. She can still change the vote, and it is counted once.
- Given Ada's vote is stored, when her connection drops and returns while the poll is open, then the same shows without a
  reload.
- Given Ada's vote is stored, when her connection drops, the host closes and reveals the poll, and her connection returns,
  then her phone shows the results with her vote marked, without a reload.
- Negative: given Grace's vote for A is stored and her connection is lost, when she taps B, then the alert "Your answer was
  not sent. Try again." shows, A stays marked "Your vote", and the big screen's numbers do not change. After the connection
  returns, when she taps B while the poll is open, then the vote is changed and "Votes" stays the same.

### AC-4: Size and accessibility checks exist

- Given the finished feature, when the E2E suite runs, then it holds passing checks for each row, and this story adds only
  what is missing:

  | View | Checked | Source |
  | --- | --- | --- |
  | Phone at 320 px: open, alert, vote received, closed, results | No sideways scrolling, nothing cut off, axe without violations, light and dark theme | #108 AC-14 |
  | Big screen at 1920 by 1080, 8 options of 100 characters, with and without image, `hideResults` on and off, before and after the reveal | No text cut off, smallest text size as #108 sets it, axe without violations | #108 AC-14 |

- Negative: given a view that scrolls sideways, cuts off text or has an axe violation, then the suite fails. No rule or view
  is excluded to pass.

### AC-5: README and decisions

- Given `README.md`, when a host or contributor reads it, then it:
  - says that hosts can add polls with 2 to 8 options, let participants choose one or several, and change a vote while
    voting is open;
  - says that phones show results only after the reveal, and what "Hide results until revealed" does on the big screen;
  - names the poll in "Adding a slide type" as the example of a type without score whose answers can change.
- Given `decisions.md`, then a dated entry records, with reasons:
  - no scores, time limit or weighting; polls do not change quiz standings;
  - a vote can be changed until voting closes, but not withdrawn;
  - percentages are of voters, so several choices can total more than 100;
  - phones get results only at the reveal, while a display link receives the counts of a hidden poll and only does not draw
    them.
- Negative: given a statement in these docs that differs from the merged code, then the review fails until the docs are
  corrected. The docs name no other product and do not link to `.github/memorybank/features/`, which is not in the
  repository.
- The format passes `npm run lint`.

### Stability and authorization (all AC)

- Every new E2E test passes `--scope created --repeat 3` with `retries` 0 and without fixed waits. A host page waits for the
  ack of a command before the next one.
- Permissions do not change. Refusals of other roles are tested in #107 and by the existing session tests.

## Existing Coverage and Gaps

Found by reading the specs; the suite was not run in this phase.

| AC | Already held | Missing |
| --- | --- | --- |
| AC-1 | `poll-authoring.spec.ts`: authoring one poll by keyboard. `poll-voting.spec.ts`: vote, change, close and reveal with two phones and commands sent over a socket; multiple choice only with hidden results | The whole journey: two polls authored in the editor, run with the presenter view's buttons, three phones, the listed numbers, and Linus without a mark in poll 2 |
| AC-2 | `poll-voting.spec.ts`: a hidden multiple-choice poll with two voters, `open` and `closed`, and a screen reload; `expectHidden` checks the slide's markup | The three-voter single-choice case with a changed vote: "Votes: 3" before and after the change, presenter 33% and 67%, and all three phones after the reveal |
| AC-3 | `poll-voting.spec.ts`: a reload while open and after the reveal, without changing the vote after the reload. `poll-layout.spec.ts`: the alert offline, but without an earlier vote | Vote changed after a reload and counted once; drop and return while open; drop, close, reveal and return; Grace's failed change of a stored vote and its retry |
| AC-4, phone row | `poll-layout.spec.ts` with `poll-voting.spec.ts`: all five states, with fit in two fonts and axe in both themes | Nothing |
| AC-4, big screen row | `poll-layout.spec.ts`: fit and 32 px text for all four variants in all three phases; axe for all four, but only after the reveal | Axe before the reveal with 8 options of 100 characters, for all four variants on both big screens |
| AC-5 | Nothing | Everything; see **Documentation Findings** |

## Documentation Findings

Statements in `README.md` that differ from the merged code and must be corrected (AC-5, negative):

1. The introduction says "Poll slides are not built yet."
2. "Adding a slide type" says "There are two examples to follow". The poll is the third, in
   `packages/shared/src/slides/poll.ts` and `apps/web/src/slides/poll/`.
3. "Live views" lists the `Audience` props without `answerFailed` (an alert says that the last answer was not stored).
4. "Live views" does not mention the optional `texts` member (`open`, `closed`, `received`), and says that the phone page
   shows "answers closed" and "answer received". A poll replaces these with "Voting is closed" and "Vote received".

Facts for the new text, checked in the code:

- Limits are 2 to 8 options (`packages/shared/src/limits.ts`).
- `poll` has `allowAnswerChange: true`, `shareResultsWithAudience: true`, and no `score` or `timeLimitMs`.
- An answer needs at least one option (`choiceResponse`), so a vote cannot be withdrawn.
- The percentage is `count / answered`, where `answered` is the number of voters.
- `session-responses.ts` sends `results` to hosts and displays in every phase, and to participants only in phase `results`.
  `PollBigScreen` does not render hidden results.
- With "Hide results until revealed", the big screen still shows the question, the options and "Votes: {n}". The presenter
  view shows the results throughout.

## UI Decision Matrix

Existing behavior that the journeys check; nothing here changes.

| Phase | Phone | Big screen, results shown | Big screen, results hidden | Presenter view |
| --- | --- | --- | --- | --- |
| `open`, no votes | Option buttons, none marked | Rows with 0, "0%", empty bars, "Votes: 0" | Options, "Votes: 0" | Rows with 0 and "0%" |
| `open`, votes | Buttons, own vote marked, "Vote received" | Rows, "Votes: {n}" | Options, "Votes: {n}" | Rows |
| `closed` | Locked buttons, own vote marked, "Voting is closed" | Rows, "Votes: {n}" | Options, "Votes: {n}" | Rows |
| `results` | Rows, "Votes: {n}", own vote marked or no mark | Rows, "Votes: {n}" | Rows, "Votes: {n}" | Rows |

## Assumptions

- ASSUMPTION-1 (AC-1; gap: how the presentation starts): as in `quiz-journeys.spec.ts`, the presentation with its "Intro"
  slide may be made through the API. Both polls are added, filled in and set in the editor, and the session is started with
  "Present".
- ASSUMPTION-2 (AC-1; gap: closing poll 2): poll 2 is revealed directly from `open`, because the table has no close step.
- ASSUMPTION-3 (AC-1; gap: "cannot be used"): locked options are focusable buttons with `aria-disabled="true"`. The test
  activates one and checks that no `respond` is sent and that the marks and numbers stay.
- ASSUMPTION-4 (AC-2; gap: "throughout"): the big screens are checked after every vote, after the change and after closing,
  not only at the end.
- ASSUMPTION-5 (AC-3; gap: how a connection is lost): `goOffline` and `goOnline` from `e2e/support/quiz-views.ts`. "Without a
  reload" is proven with `watchForText`, whose value is lost by a reload.
- ASSUMPTION-6 (AC-4; gap: smallest size): 32 px at 1920 by 1080. #108 allowed 28 px only as a fallback, and the merged checks
  require 32.
- ASSUMPTION-7 (AC-5; gap: date and title): the entry is dated 2026-12-28 (UTC) and stands at the top of `decisions.md`.
- ASSUMPTION-8 (AC-5; gap: scope of "these docs"): the four README findings above are corrected in this story, because the
  negative criterion covers existing statements too.

## BDD Scenarios

```gherkin
Feature: Poll journeys and docs

  # AC-1
  Scenario: A host authors two polls and runs them with three participants
    Given a signed-in host has authored a single-choice poll with A and B and a multiple-choice poll with C and D
    And the host presents it while Ada, Grace and Linus have joined on their phones
    When Ada and Grace vote A and Linus votes B
    Then each phone shows "Vote received"
    And both big screens show A 2, 67% and B 1, 33%, and "Votes: 3"
    When Ada changes her vote to B
    Then only B is marked "Your vote" on her phone
    And both big screens show A 1, 33% and B 2, 67%, and "Votes: 3"
    When the host closes and then reveals poll 1
    Then each phone shows the rows of the big screens with its own vote marked "Your vote"
    When Ada votes C and D and Grace votes D in poll 2
    Then both big screens show C 1, 50% and D 2, 100%, and "Votes: 2"
    When the host reveals poll 2
    Then Ada's phone marks C and D, Grace's marks D and Linus's shows the rows without a mark

  Scenario Outline: Phones show no results before the reveal
    Given poll 1 is <phase> and all three have voted
    Then no phone shows a bar, a count per option or a percentage

    Examples:
      | phase  |
      | open   |
      | closed |

  Scenario: A closed poll takes no votes
    Given poll 1 is closed and each phone shows "Voting is closed" and its own vote
    When Ada activates another option
    Then nothing is sent and her mark stays
    And the numbers on both big screens stay the same

  # AC-2
  Scenario: Hidden results reach the big screens only at the reveal
    Given an open poll with "Hide results until revealed" on
    When Ada and Grace vote A, Linus votes B and Ada changes her vote to B
    Then both big screens show the question, both options and "Votes: 3"
    And the presenter view shows A 1, 33% and B 2, 67%
    When the host reveals the results
    Then both big screens and all phones show A 1, 33% and B 2, 67% without a reload

  Scenario Outline: A big screen holds no trace of hidden results
    Given a poll with hidden results and votes is <phase>
    Then neither big screen holds a bar, a count per option or a percentage, visible or hidden

    Examples:
      | phase  |
      | open   |
      | closed |

  # AC-3
  Scenario: A vote survives a reload and can still be changed
    Given Ada's vote for A is stored and the poll is open
    When she reloads
    Then "Vote received" shows, A is marked "Your vote" and "Votes" is unchanged
    When she changes her vote to B
    Then it is counted once

  Scenario: A vote survives a lost connection while the poll is open
    Given Ada's vote for A is stored and the poll is open
    When her connection drops and returns
    Then "Vote received" shows and A is marked "Your vote" without a reload

  Scenario: The reveal happens while a phone is disconnected
    Given Ada's vote is stored and her connection has dropped
    When the host closes and reveals the poll and her connection returns
    Then her phone shows the results with her vote marked, without a reload

  Scenario: A change made while disconnected is not sent
    Given Grace's vote for A is stored and her connection is lost
    When she taps B
    Then the alert "Your answer was not sent. Try again." shows and A stays marked "Your vote"
    And the big screen's numbers do not change
    When her connection returns and she taps B while the poll is open
    Then B is marked "Your vote", the counts follow and "Votes" stays the same

  # AC-4
  Scenario: The phone fits and is accessible in every state
    Given a 320 px phone and the longest poll texts
    Then open, alert, vote received, closed and results fit without sideways scrolling or cut-off text
    And axe reports no violation in the light and the dark theme

  Scenario Outline: The big screen fits and is accessible before and after the reveal
    Given a poll with 8 options of 100 characters, <image> image and hideResults <hidden> at 1920 by 1080
    Then before and after the reveal no text is cut off or smaller than 32 px
    And axe reports no violation

    Examples:
      | image   | hidden |
      | with    | on     |
      | with    | off    |
      | without | on     |
      | without | off    |

  Scenario: A layout or accessibility fault fails the suite
    Given a view that scrolls sideways, cuts off text or has an axe violation
    When the E2E suite runs
    Then it fails, and no rule or view is excluded

  # AC-5
  Scenario: The docs describe polls as built
    Given the merged code of #107 and #108
    When a reviewer compares README.md and decisions.md with it
    Then every point of AC-5 is present and npm run lint passes

  Scenario: A wrong statement fails the review
    Given README.md still says that poll slides are not built yet
    When the docs are reviewed
    Then the review fails until the statement is corrected
```

## Test Awareness Matrix

| Category | Applicable? | What to test, why, and what to watch out for |
| --- | --- | --- |
| **Unit Tests (Backend)** | Not Applicable | No app code changes. |
| **Unit Tests (Frontend)** | Not Applicable | No app code changes; #107 and #108 hold the unit tests. |
| **API Integration Tests** | Not Applicable | No server change. #108 covers disclosure, removal, restart and standings. |
| **E2E / Playwright Tests** | Required | The journeys of AC-1, AC-2 and AC-3. Watch out: (1) wait with `watchCommandAcks` after each presenter button; (2) Playwright waits for `aria-disabled` buttons to become enabled, so activate a locked option by keyboard or with `force`; (3) `results` are throttled, so assert the final numbers with retrying checks; (4) start `watchForText` before going offline; (5) reuse `poll-views.ts` and `quiz-views.ts`, and leave no fixed wait. |
| **Accessibility (WCAG 2.1 AA)** | Required | E2E: axe on the big screens before the reveal for the four long variants (AC-4). Phone states are held. Keyboard-only authoring and voting are held by `poll-authoring.spec.ts` and `poll-voting.spec.ts`. Watch out: `expectBigScreenState` runs axe in both themes, so mind the 240 s limit of that test; use `allAxeRules` and no exclusions. |
| **Responsive layout** | Required | E2E: 320 px phone and 1920 by 1080 big screen (AC-4). Held; keep passing. |
| **Translations / i18n** | Not Applicable | No new UI text. The journeys check the existing English texts. |
| **Role-Based / Authorization** | Not Applicable | Permissions do not change; refusals are covered by #107 and the session tests. |
| **Security (OWASP)** | Required | E2E: no result on a phone before the reveal (AC-1) and none in the page of a big screen with hidden results (AC-2). Watch out: the display link does receive the counts, so check the page and not the socket. |
| **Documentation review** | Recommended | `@code-review` compares each statement with the code (AC-5); `npm run lint` checks the format. |

### Carried over from the #108 reviews

Listed in `plan.md`. No criterion of this story requires them, so they are Recommended:

- E2E: the host leaves the poll and returns before the reveal (#108 AC-9) and after it (#108 AC-7).
- E2E: `expectPollContrast` on the presenter view.
- `expectMarked` in `poll-voting.spec.ts` should require the option's name to end with "Your vote". Move it to
  `e2e/support/poll-views.ts` when the new journeys use it too.
- `poll-live.spec.ts` repeats `PRESENTER` and `openPoll` from `poll-views.ts`; import them.

## Open Questions

Blocking: none. No approved criterion conflicts with the merged code.

- **OQ-1** (Non-blocking, outside the AC): `CHANGELOG.md` has no line for polls under "Unreleased", although the README asks
  for one with each change that users notice. Taken: add one line in this story. Alternative: leave it to the release.
- **OQ-2** (Non-blocking, AC-3): README "Adding a slide type", step 8, asks for an E2E test of an answer kept after a server
  restart. For polls only an integration test exists (#108 AC-3), and AC-3 here does not name a restart. Taken: add none.
  Alternative: add a poll case modelled on `quiz-restart.spec.ts`.

## Discovered Requirements

None.
