# Requirements: #103 Answer and reveal a quiz question live

**Story**: [#103](https://github.com/sthirion/synapse/issues/103) | **Scope**: `[frontend]` | **Effort**: L
**Mode**: approved AC, copied verbatim from the tracker | **Builds on**: #102, #98 | **Consumed by**: #105, #106, #108

As a participant, I want to answer from my phone and see how I did, so that taking part is fun.

## Scope

In scope: answering on the phone, the reveal on every live view, live counts for the host, option letters and shapes,
and the changes in `useLiveSession` and `LivePage` that the first answering slide type needs.

Out of scope:

- The quiz type, scoring and role configs (#102, #100). The server and `packages/shared` do not change.
- Leaderboard, podium, and the participant's total and rank (#105).
- Journeys with several participants, dropped connections and restarts, and the load check (#106).

There is no new route, socket event, error code or environment variable.

## Codebase Findings

Checked against the code after #102 and #98 were merged. No approved criterion conflicts with it.

| Finding | Where | Effect |
| --- | --- | --- |
| The quiz views are read-only: question and a plain list, no answering, marks, counts, letters or shapes | `slides/quiz/QuizSlideViews.tsx` | This story replaces them (AC-1, AC-2, AC-6 to AC-10) |
| `ShownOption` turns a missing `correct` into `false`, and no helper reads `multiple` | `slides/quiz/quizConfig.ts` | The phone needs a tolerant read of `multiple` |
| The views drop options with a blank text before rendering | `QuizSlideViews.tsx` `Options` | Letters must come from the position in the config, not in the filtered list (AC-9) |
| `sending` is one flag for all slides, and `onState` does not touch it | `useLiveSession.ts` `respond`, `onState` | It blocks the next slide for up to 10 s (AC-4) |
| `answers.current` counts answers over all slides; an answer that is no longer the latest updates nothing and is not repeated | `useLiveSession.ts` `answer`, `respond` | An answer to slide B hides the outcome of slide A (AC-4) |
| A `state` with my answer keeps an existing alert of the same slide, and a later failure sets a new one | `useLiveSession.ts` `onState`, `respond` | "Answer received" and "Your answer was not sent. Try again." can show together (AC-3) |
| `already_answered` on the second attempt counts as accepted, with the payload just sent | `useLiveSession.ts` `answer` | After an earlier, different answer without a reply, the wrong option would be marked as mine (AC-3) |
| #98 is in place: a late failure shows no alert on another slide, but does show after a return to the answered slide | `useLiveSession.ts`, its tests | AC-4 keeps both |
| "Answer received" is a plain paragraph outside any live region | `LivePage.tsx` | It is not announced (AC-3) |
| Alert, "Answer received" and countdown come after the slide view | `LivePage.tsx` | They are off screen below six long options (AC-9) |
| "Results are in" shows and is announced for every type in phase `results` | `LivePage.tsx`, `useSessionAnnouncement.ts` | The quiz result needs its own live region; the page announcement stays |
| The countdown runs on all four views and announces at 10, 5 and 0 seconds, except on the big screen | `Countdown.tsx`, `BigScreenSession.tsx` | Kept and verified for quiz (AC-5) |
| `feedback` is a separate event after the `state` of the reveal, only for participants who answered; sent again on a reconnect and when the host returns to the slide | `session-responses.ts` `connected`, `changed`, `sendFeedback` | The phone handles late or missing feedback (AC-7) |
| Hosts and displays get `results` while answers are open; phones never do for quiz | `session-responses.ts` `sendResults` | AC-6 and AC-8 need no new data |
| The host's big screen reduces the config in the browser, but `live.results` with the counts is passed in every phase | `BigScreenSession.tsx` | The quiz view itself must keep counts out of the page before the reveal (AC-6) |
| Big-screen images keep at least 240 units, and long text is clipped | `styles/bigscreen.css` `.live-slide__image`, `.live-options` | For quiz the image must shrink to nothing; keep the rule for content slides (AC-6) |
| The remote shows only the slide title and has no slide view | `RemotePage.tsx`, `defineSlideLiveViews.ts` | It needs a way to show quiz options (AC-8) |

Tests of #102 and #98 that assert the old behavior and must change with it:

- `QuizSlideViews.test.tsx`: "with no way to answer", "shows the same slide on the ... in phase ...", and the phone test
  that expects no radio or checkbox.
- `e2e/quiz-authoring.spec.ts`: `expectNoAnswerControls` on the phone.
- `LivePage.test.tsx` "phase %s with answer %s adds %j" reads only `p:not([role])`; it changes only if the markup of
  "Answer received" does.

## Contract (existing)

The story text says `me.feedback`; feedback arrives in the `feedback` event and reaches the view as its `feedback` prop.

`respond` message and two possible acks:

```json
{ "slideId": "7b0c1c0e-3f0e-4b52-9a53-0d7a3a1f8a10", "payload": { "optionIds": ["5b0f6d0e-0a57-4a0e-9d0a-0f4f3c1f7a01"] } }
```

```json
[{ "ok": true }, { "ok": false, "error": "already_answered" }]
```

Config for phones and displays (`correct` only in phase `results`; the presenter view and remote get the full config):

```json
{ "title": "Largest planet?", "multiple": false, "options": [{ "id": "5b0f6d0e-0a57-4a0e-9d0a-0f4f3c1f7a01", "text": "Jupiter" }] }
```

`results` payload, for hosts and displays:

```json
{ "answered": 4, "counts": { "5b0f6d0e-0a57-4a0e-9d0a-0f4f3c1f7a01": 3 } }
```

`feedback` event, for a participant who answered:

```json
{ "slideId": "7b0c1c0e-3f0e-4b52-9a53-0d7a3a1f8a10", "feedback": { "correct": true, "points": 875 } }
```

Input rules, enforced by the server since #102: 1 to 6 distinct option ids of this slide, and exactly one when the
question has one correct option. A refusal is `invalid_response`.

## Requirements

All are priority Must, tracker story #103.

| ID | The system shall | Precondition | Actor | AC |
| --- | --- | --- | --- | --- |
| REQ-QUIZ-011 | let a participant answer a quiz question once | Quiz slide open, joined | Participant | AC-1, AC-2, AC-3 |
| REQ-QUIZ-012 | never let an earlier slide's answer block the current slide | An earlier answer is pending | Participant | AC-4 |
| REQ-QUIZ-013 | count down on every live view | Quiz slide open | All roles | AC-5 |
| REQ-QUIZ-014 | show question, options and answered count, then the reveal, on the big screen | Live quiz slide | Host, display | AC-6 |
| REQ-QUIZ-015 | show each participant their result | Quiz slide revealed | Participant | AC-7 |
| REQ-QUIZ-016 | show the host correct options and live counts | Live quiz slide | Host | AC-8 |
| REQ-QUIZ-017 | be usable without color, with a keyboard or screen reader, and at 320 px | Live quiz slide | All roles | AC-9, AC-10 |

## Acceptance Criteria

"Locked" means: the options stay readable, cannot be changed or sent, and are exposed as disabled to assistive
technology. "Big screen" means the host's window and the display link.

### AC-1: Answer a question with one correct option

- Given an open question with `multiple` `false` and no answer yet, when the participant activates an option, then
  `respond` is sent once with `{ optionIds: [that id] }`. There is no submit button.
- Given the answer is being sent, then the options are locked, the chosen one is marked "Your answer" and "Sending..."
  shows. Further taps send nothing.
- Negative: given the answer fails with an error other than `already_answered`, when the slide is still open, then the
  alert for that error shows, the mark is removed and the options can be used again.
- Negative: given phase `closed` or `results`, when the participant taps an option, then nothing is sent and no alert
  shows, because the options are locked.

### AC-2: Answer a question with several correct options

- Given an open question with `multiple` `true` and no answer yet, then each option is a checkbox, the hint "Select one or
  more options, then submit." shows, and there is a "Submit answer" button.
- Given a selection, when the participant submits, then `respond` is sent once with exactly the selected ids, and AC-1's
  sending rules apply. Selecting alone sends nothing.
- Negative: given nothing is selected, when the participant submits, then nothing is sent and "Select at least one
  option." shows as an alert. It goes when an option is selected.
- Negative: given sending fails with an error other than `already_answered`, then the alert shows and the selection is
  kept, so the participant can submit again.
- Negative: given a selection that was not submitted, when answers close, then nothing is sent, the options are locked and
  none is marked "Your answer".

### AC-3: The answer is confirmed and final

- Given a sent answer, when it is acknowledged, then "Answer received" shows and is announced politely once, the chosen
  options stay marked "Your answer", and the options are locked. "Answer received" never shows before the ack or a `state`
  with the answer.
- Given a stored answer, when the page is reloaded or reconnects in phase `open` or `closed`, then "Answer received", the
  marks and the lock are shown again from `state.me.response`.
- Given an answer that was stored although its reply was lost, when a `state` with my answer arrives, then the stored
  answer is shown, any answer alert goes, and a failure that arrives later for that slide shows no alert. This holds for
  types that do not allow changes; a failed change of an answer still shows its alert for types that do.
- Negative: given the server says `already_answered` on the first attempt, then "You already answered this slide." shows
  and the options are locked, with none marked, until a `state` brings the stored answer.
- Negative: given an earlier answer to this slide ended without a reply, when a different answer gets `already_answered`,
  on the first or second attempt, then the alert "You already answered this slide." shows and the options are locked, with
  none marked, until a `state` brings the stored answer.

### AC-4: An earlier slide does not block the current one

- Given an answer to slide A is pending, when a `state` with slide B arrives, then `sending` is `false` on slide B and its
  options can be used at once.
- Given the participant then answers slide B, when the answer to slide A succeeds or fails, then `sending`, the
  confirmation and the alert of slide B do not change.
- Given an answer to slide A is still pending, when the host goes to slide B and back to slide A, then `sending` is `true`
  again on slide A and its options are locked, until that answer finishes or a `state` holds my answer. Its outcome then
  shows on slide A as in AC-1 to AC-3. This also holds when the participant answered slide B in between.
- Negative: given an answer to slide A is pending, when a `state` with the same slide arrives (for example phase
  `closed`), then `sending` stays `true` until that answer finishes or the `state` holds my answer.

### AC-5: Countdown

- Given an open question, then phone, big screen, presenter view and remote show the time left and count down to 0:00.
- Given the countdown reaches 10 and 5 seconds, then phone, presenter view and remote announce it politely, once each, and
  "Time is up" at 0. Given a view opened with 10 seconds or less left, then it announces the seconds left once.
- Negative: given the big screen, when time runs, then nothing is announced.
- Negative: given answers are closed or revealed, then no view shows a countdown.
- Negative: given the time is up but the `closed` state has not arrived, when the participant answers and gets
  `answers_closed`, then "Answers are closed, so this answer was not counted." shows and no confirmation.

### AC-6: Big screen

- Given phase `open` or `closed`, then the big screen shows the question, the image if there is one, all options and
  "Answered: {n}", where `n` is `results.answered` and follows each `results` event.
- Negative: given phase `open` or `closed`, then the page holds no bar, no count per option and no correct mark, also not
  as hidden text.
- Given the reveal, then each option also shows its count and a bar with length `count / answered`, and each correct
  option is marked with a check mark and the text "Correct". "Answered: {n}" stays.
- Given nobody answered, when the results are revealed, then every option shows 0 and an empty bar.
- Given a question of 200 characters and 6 options of 100 characters in ordinary words (at most 9 letters), when the big
  screen shows them at 1920 by 1080 with the join area, in any phase, then no text of the slide view (question, options,
  counts, marks and answered count) is cut off or smaller than 32 px. The join area and countdown keep their present
  sizes. An image gives up its space first, down to nothing.

### AC-7: Reveal on the phone

- Given the reveal and feedback, then the phone shows the result of the table below, and the result is announced politely
  once, without moving the focus.

  | My answer | Feedback | Shown |
  | --- | --- | --- |
  | Yes | `correct: true`, 875 | "Correct" and "875 points" |
  | Yes | `correct: false`, 0 | "Not correct" and "0 points" |
  | Yes | Missing or unreadable | Only "Results are in"; the result follows when feedback arrives |
  | None | None | "You did not answer" and "0 points" |

- The options are locked. Correct ones are marked "Correct" and mine "Your answer"; one option can have both.
- Points use the number format of the language, for example "1,000 points".
- Given the page is reloaded after the reveal, or the host returns to the question, then the same result shows.
- Negative: given phase `open` or `closed`, then the phone shows no result, no points and no correct mark.
- Negative: given feedback for another slide, then it is not shown on this one.

### AC-8: Presenter view and remote

- Given a live quiz slide in any phase, then the presenter view and the remote show all options, mark the correct ones
  "Correct", and show how many chose each. The counts follow each `results` event, also while answers are open.
- The remote keeps its move buttons above the slide title, and options come after the title.
- Negative: given a content slide, then the presenter view and the remote are unchanged.
- Negative: given no results yet, then each count shows "-", as the answer count does today.

### AC-9: Letters, shapes, size and layout

- On phone, big screen, presenter view and remote, the options have the letters A to F in config order, each with its own
  shape. The same option has the same letter and shape on every view and in every phase.
- Nothing is told by color alone: chosen, correct and not correct also have text or an icon with a text alternative.
- Given a phone 320 px wide and texts at their maximum length without spaces, then nothing scrolls sideways or is cut
  off, in every answer state. Every option and the submit button are at least 44 by 44 px. The same holds for the remote.
- Given a phone of 320 by 568 px with 6 options of 100 characters, when an alert or "Answer received" appears, then it is
  inside the viewport, wherever the participant had scrolled to. The time left is inside the viewport while the question
  is open.
- Text, including alerts and results, has a contrast of at least 4.5:1, and shapes, bars, borders and focus indicators at
  least 3:1, in light and dark theme.
- Negative: given an answer alert, then it does not cover the option or button that has focus.

### AC-10: Keyboard, screen reader, texts and robustness

- Given only a keyboard, then a participant can answer both kinds of question. Focus stays on the option or button used
  while the answer is sent, confirmed, refused, closed and revealed.
- Each option's accessible name has its letter and text, for example "A: Jupiter", and its state ("Your answer",
  "Correct") is exposed. The options form a list or group named by the question. Shapes are hidden from assistive
  technology.
- All new texts come from the translations. Questions and options show as plain text.
- Negative: given values that are missing or unreadable, then no view crashes:

  | Value | Shown |
  | --- | --- |
  | Question missing or blank | Left out |
  | Options missing, or not a list | Left out; the phone offers no submit button |
  | My answer unreadable | "Answer received" and locked options, none marked |
  | Results missing or unreadable | Big screen: "Answered: -"; after the reveal each count is "-" without a bar |
  | A count missing for one option | "-" without a bar, for that option |

- Content slides and their tests are unchanged.

## BDD Scenarios

```gherkin
Feature: Answer and reveal a quiz question live

  # AC-1
  Scenario: A tap answers a question with one correct option
    Given an open question with one correct option on Ada's phone
    When Ada taps "Jupiter"
    Then one answer with only "Jupiter" is sent
    And "Sending..." shows and the options are locked
    When Ada taps "Mars"
    Then no other answer is sent

  Scenario: A refused answer can be tried again
    Given an open question with one correct option on Ada's phone
    When Ada taps "Jupiter" and the server refuses it with "rate_limited"
    Then the alert "Too many attempts. Wait a moment and try again." shows
    And no option is marked "Your answer"
    And Ada can tap an option again

  Scenario Outline: Options of a question that is not open do nothing
    Given a question in phase "<phase>" that Ada did not answer
    When Ada taps "Jupiter"
    Then no answer is sent and no alert shows

    Examples:
      | phase   |
      | closed  |
      | results |

  # AC-2
  Scenario: Select and submit several options
    Given an open question with several correct options on Ada's phone
    When Ada selects "Red" and "Blue"
    Then no answer is sent
    When Ada submits
    Then one answer with "Red" and "Blue" is sent

  Scenario: Submitting without a selection
    Given an open question with several correct options on Ada's phone
    When Ada submits without a selection
    Then no answer is sent
    And the alert "Select at least one option." shows
    When Ada selects "Red"
    Then no alert shows

  Scenario: The selection survives a failed submit
    Given Ada selected "Red" and "Blue"
    When Ada submits while disconnected
    Then the alert "Your answer was not sent. Try again." shows
    And "Red" and "Blue" are still selected

  Scenario: A selection that was not submitted does not count
    Given Ada selected "Red" and did not submit
    When the host closes the answers
    Then no answer is sent and the options are locked
    And no option is marked "Your answer"

  # AC-3
  Scenario: The answer is confirmed after the ack
    Given Ada tapped "Jupiter" and the answer is being sent
    Then "Answer received" does not show
    When the server accepts the answer
    Then "Answer received" shows and is announced politely once
    And "Jupiter" is marked "Your answer" and the options are locked

  Scenario Outline: The confirmation survives a reload
    Given Ada's answer "Jupiter" was accepted and the question is in phase "<phase>"
    When Ada reloads the page
    Then "Answer received" shows
    And "Jupiter" is marked "Your answer" and the options are locked

    Examples:
      | phase  |
      | open   |
      | closed |

  Scenario: The answer was stored but its reply was lost
    Given Ada tapped "Jupiter" and the connection dropped before the reply
    And the alert "Your answer was not sent. Try again." shows
    When Ada's phone reconnects and the state holds the answer "Jupiter"
    Then "Answer received" shows
    And no answer alert shows

  Scenario: A late failure does not contradict a stored answer
    Given the state already holds Ada's answer to this question
    When the pending attempt for that answer fails with "timeout"
    Then "Answer received" still shows
    And no answer alert shows

  Scenario: A failed change still shows its alert for a type that allows changes
    Given a slide type that allows changes and a state that holds Ada's answer
    When Ada changes the answer and both attempts time out
    Then the alert "Your answer was not sent. Try again." shows

  Scenario: The first attempt finds an earlier answer
    Given an open question on Ada's phone
    When Ada taps "Mars" and the server refuses it with "already_answered"
    Then the alert "You already answered this slide." shows
    And the options are locked and none is marked "Your answer"

  Scenario Outline: A different answer is not confirmed in place of the stored one
    Given Ada's answer "Jupiter" got no reply to either attempt
    When Ada taps "Mars" and its <attempt> attempt gets "already_answered"
    Then the alert "You already answered this slide." shows
    And the options are locked and none is marked "Your answer"
    When a state with the stored answer "Jupiter" arrives
    Then "Jupiter" is marked "Your answer" and no answer alert shows

    Examples:
      | attempt |
      | first   |
      | second  |

  # AC-4
  Scenario: A pending answer does not block the next question
    Given Ada's answer to question 1 is pending
    When the host shows question 2
    Then Ada can tap an option of question 2 at once

  Scenario Outline: An earlier answer that finishes late changes nothing
    Given Ada's answer to question 1 is pending
    And Ada's answer to question 2 is being sent
    When the answer to question 1 <outcome>
    Then question 2 still shows "Sending..." and no answer alert

    Examples:
      | outcome              |
      | is accepted          |
      | fails with "timeout" |

  Scenario Outline: Returning to a question whose answer is still pending
    Given Ada's answer to question 1 is pending
    When the host shows question 2, Ada <does> and the host shows question 1 again
    And the state holds no answer from Ada
    Then "Sending..." shows on question 1 and its options are locked
    When the server accepts the answer to question 1
    Then "Answer received" shows on question 1

    Examples:
      | does               |
      | does not answer it |
      | answers it         |

  Scenario: A phase change keeps the sending state
    Given Ada's answer to question 1 is pending
    When the host closes the answers of question 1 and the state holds no answer from Ada
    Then "Sending..." still shows

  # AC-5
  Scenario Outline: The last seconds are announced politely
    Given an open question on the <view>
    When 10 seconds are left
    Then "10 seconds left" is announced once
    When 5 seconds are left
    Then "5 seconds left" is announced once
    When no time is left
    Then "Time is up" is announced once

    Examples:
      | view           |
      | phone          |
      | presenter view |
      | remote         |

  Scenario: The big screen counts down silently
    Given an open question on the big screen
    When 10 seconds are left
    Then the countdown shows 0:10
    And nothing is announced

  Scenario Outline: No countdown once answers are closed
    Given a question in phase "<phase>"
    When the phone, big screen, presenter view and remote show it
    Then none of them shows a countdown

    Examples:
      | phase   |
      | closed  |
      | results |

  Scenario: An answer after the time ran out
    Given the countdown on Ada's phone shows 0:00 and the question is still open there
    When Ada answers and the server refuses it with "answers_closed"
    Then the alert "Answers are closed, so this answer was not counted." shows
    And "Answer received" does not show

  # AC-6
  Scenario Outline: The big screen gives nothing away before the reveal
    Given 3 participants answered a question in phase "<phase>"
    When the <screen> shows it
    Then it shows the question, all options and "Answered: 3"
    And the page holds no bar, no count per option and no correct mark

    Examples:
      | screen            | phase  |
      | host's big screen | open   |
      | host's big screen | closed |
      | display link      | open   |
      | display link      | closed |

  Scenario: The reveal on the big screen
    Given 4 participants answered, 3 of them "Jupiter", which is correct
    When the host reveals the results
    Then "Jupiter" shows the count 3, a bar of 75 percent and "Correct"
    And the other options show their counts and bars and no "Correct"

  Scenario: A reveal without answers
    Given nobody answered the question
    When the host reveals the results
    Then every option on the big screen shows 0 and an empty bar

  Scenario Outline: The longest texts fit the big screen
    Given a question of 200 and 6 options of 100 characters in ordinary words, with an image
    When the big screen shows it in phase "<phase>" at 1920 by 1080 with the join area
    Then no text of the slide view is cut off or smaller than 32 px

    Examples:
      | phase   |
      | open    |
      | closed  |
      | results |

  # AC-7
  Scenario Outline: Each phone shows its own result
    Given Ada <answer>
    When the host reveals the results
    Then Ada's phone shows "<result>" and "<points>"
    And the result is announced politely once and the focus does not move

    Examples:
      | answer                       | result             | points     |
      | answered correctly for 875   | Correct            | 875 points |
      | answered with a wrong option | Not correct        | 0 points   |
      | did not answer               | You did not answer | 0 points   |

  Scenario: Feedback that comes later than the reveal
    Given Ada answered and the results are revealed
    When no feedback has arrived
    Then the phone shows "Results are in" and no points
    When feedback with 875 points arrives
    Then the phone shows "Correct" and "875 points"

  Scenario Outline: The result shows again
    Given Ada's phone shows "Correct" and "875 points"
    When <event>
    Then the phone shows "Correct" and "875 points"

    Examples:
      | event                                             |
      | Ada reloads the page                              |
      | the host shows another slide and then returns     |

  Scenario Outline: No result before the reveal
    Given Ada answered and the question is in phase "<phase>"
    Then Ada's phone shows no result, no points and no correct mark

    Examples:
      | phase  |
      | open   |
      | closed |

  Scenario: Feedback for another question is not shown
    Given Ada answered question 2 and its results are revealed
    When only feedback for question 1 has arrived
    Then question 2 shows "Results are in", no result and no points

  # AC-8
  Scenario Outline: The host sees correct options and live counts
    Given an open question with the correct option "Jupiter" and no answers on the <view>
    Then "Jupiter" is marked "Correct" and every count is 0
    When a participant answers "Mars"
    Then "Mars" shows the count 1

    Examples:
      | view           |
      | presenter view |
      | remote         |

  Scenario Outline: Counts before any results arrive
    Given a live quiz slide for which no results have arrived
    When the host opens the <view>
    Then every option shows "-" as its count

    Examples:
      | view           |
      | presenter view |
      | remote         |

  Scenario: The remote of a content slide is unchanged
    Given a content slide with a title and a body
    When the host opens the remote
    Then it shows the title and not the body

  # AC-9
  Scenario: Letters and shapes are the same everywhere
    Given a question with 6 options
    When the phone, big screen, presenter view and remote show it
    Then the options have the letters A to F and 6 different shapes
    And each option has the same letter and shape on every view

  Scenario Outline: Answer states fit a small phone
    Given a question of 200 and 6 options of 100 characters, all without spaces
    And a phone of 320 by 568 pixels in <theme> theme
    When the phone shows <state>
    Then nothing scrolls sideways and every target is at least 44 by 44 pixels
    And axe finds no violation

    Examples:
      | theme | state               |
      | light | an open question    |
      | dark  | an open question    |
      | light | an answer alert     |
      | dark  | an answer alert     |
      | light | the received answer |
      | dark  | the received answer |
      | light | the reveal          |
      | dark  | the reveal          |

  Scenario: An alert is in view on a small phone
    Given a phone of 320 by 568 pixels scrolled to the last of 6 long options
    When Ada taps it while disconnected
    Then the answer alert is inside the viewport
    And it does not cover the tapped option

  # AC-10
  Scenario: Answer with only the keyboard
    Given an open question with several correct options
    When Ada selects two options and submits with only the keyboard
    Then "Answer received" shows
    And the focus is still on the submit button

  Scenario Outline: Unreadable values do not crash a view
    Given <value>
    When the <view> renders the question
    Then it shows <shown>

    Examples:
      | value                                | view       | shown                                  |
      | a blank question                     | phone      | the options and no question            |
      | options that are not a list          | phone      | the question and no submit button      |
      | a stored answer with no ids          | phone      | "Answer received" and no "Your answer" |
      | results that are not an object       | big screen | "Answered: -"                          |
      | revealed results without one count   | big screen | "-" and no bar for that option         |
```

## Test Awareness Matrix

| Category | Applicable? | What to test | Why | Watch out for |
| --- | --- | --- | --- | --- |
| **Unit Tests (Backend)** | Not Applicable | None | The server and `packages/shared` do not change | None |
| **Unit Tests (Frontend)** | Required | `useLiveSession`: `sending` per slide, stored answer against late failures, `already_answered` after an unknown outcome. Quiz views per phase. `LivePage`, big screen, presenter view and remote with the real quiz type. Countdown on each view | AC-1 to AC-8, AC-10 | Fake socket and fake timers. `Countdown.test.tsx` covers the steps; do not repeat them. The alert rule must not hide a failed change for types that allow changes. Update the #102 tests listed under Codebase Findings |
| **API Integration Tests** | Not Applicable | None | `respond`, `results` and `feedback` are covered by #100 and #102 | None |
| **E2E / Playwright Tests** | Required | One quiz with a single and a several-answer question on host, display link and phone: answer by keyboard only, reload, close, reveal. Phone at 320 by 568: longest texts, targets, alert and time in view. Remote at 320 px, presenter view at 1024 px, big screen at 1920 by 1080 with the longest texts | AC-1 to AC-3, AC-6 to AC-10 | `seedQuizDeck` makes one quiz slide with one correct option; it needs an extension. Wait for the command ack before the next host command (`watchCommandAcks`). Go offline to get an alert. Longer journeys are #106 |
| **Accessibility (WCAG 2.2 AA)** | Required | Component tests: names, groups, disabled state, one polite announcement, focus kept. E2E: axe with contrast in both themes on open, alert, received and revealed states. E2E: in both themes, the ratio of shapes, bars, option borders and focus indicators to their adjacent color from computed styles, at least 3:1 | AC-3, AC-5, AC-7, AC-9, AC-10 | A live region must exist before its text changes. The native `disabled` attribute loses focus. Axe does not check the 3:1 contrast; `focusedContrast` in `e2e/support/accessibility.ts` does so for focus |
| **Translations / i18n** | Required | Component tests: new texts come from `en.ts`, covered by the pseudo-language test; "1 point" and "1,000 points" | AC-7, AC-10 | Letters are part of the accessible name |
| **Role-Based / Authorization** | Not Applicable | None | No permission changes: only participants answer, and only the session's host opens the presenter view and remote, as today | Existing tests cover the refusals |
| **Security (OWASP)** | Required | Component tests: the host's big-screen window, which receives the full config and the counts, renders no correct mark or count per option before the reveal; markup in texts is plain text | AC-6, AC-10 | Search the whole DOM, attributes included |

## Assumptions

- **ASSUMPTION-1** (gap: number of seconds announced): the existing steps 10, 5 and 0 of `Countdown` are kept.
- **ASSUMPTION-2** (gap: how the remote shows options): the live view contract gets an optional view for the remote, so
  content slides stay as they are.
- **ASSUMPTION-3** (gap: which shapes): circle, triangle, square, diamond, star and hexagon for A to F. Colors are
  optional decoration.
- **ASSUMPTION-4** (gap: letters when a view leaves out a blank option): the letter follows the position in the config.
  A slide that is ready to present has no blank option.
- **ASSUMPTION-5** (gap: `multiple` missing or unreadable on the phone): treated as `false`.
- **ASSUMPTION-6** (gap: bars with several correct options): bars of one question can add up to more than 100 percent,
  because AC-6 sets the length to `count / answered`. The count is shown, not a percentage.
- **ASSUMPTION-7** (gap: unsent selection): it is lost on a reload.
- **ASSUMPTION-8** (gap: image on phones): not shown, as in #102.
- **ASSUMPTION-9** (gap: editor previews): they keep the plain list of #102, without letters and shapes.
- **ASSUMPTION-10** (gap: where time, alert and confirmation go on phones): any place that meets AC-9. A changed position
  on `LivePage` must not change content slides.
- **ASSUMPTION-11** (gap: time is up on the phone before the server closes): options stay usable, since the server clock
  decides.
- **ASSUMPTION-12** (gap: "Results are in" next to a result): the page keeps showing and announcing it for every type. The
  quiz result is announced in its own live region.
- **ASSUMPTION-13** (gap: "a `state` holds my answer" for types that allow changes): an older answer in the `state` does
  not end `sending` for a newer one. Quiz does not allow changes, so there any stored answer counts.
- **ASSUMPTION-14** (gap: second attempt for slide A after slide B was answered): whether it is repeated is up to the
  implementer, as long as its outcome shows on slide A only.

## Notes for Other Stories

- **#105** relies on the phone's result area, which shows in phase `results` also without an answer or feedback, and on
  the remote's optional slide view below the move buttons.
- **#106** keeps the journeys with several participants, dropped connections and restarts. The 320 px and axe checks of
  answer states are done here.
- **#108** can reuse the letters and shapes, the bars, the per-slide `sending` and the remote view. Its votes can change,
  so AC-3's lock and its rule that hides alerts do not apply to it.

## Open Questions

None.

## Discovered Requirements

None.

## Traceability

The AC equal the tracker text of 2026-12-26 (approval marker `5d2ac919...`). Every table, list and text they refer to is
inside them: the result table (AC-7), the unreadable-values table (AC-10) and the definitions of "Locked" and "Big screen".

**Tracker verdict**: Not needed (approved AC).
