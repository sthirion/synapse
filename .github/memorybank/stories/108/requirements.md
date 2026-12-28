# Requirements: 108 — Vote in a poll and see the results live

- **Tracker story**: 108 (full-stack: web client, plus integration tests of the unchanged live engine)
- **Mode**: approved AC. **Terms** and **Acceptance Criteria** are copied verbatim from `context.md`; do not reword them.
- **Tracker verdict**: Not needed

## Requirements

| ID | The system shall | Actor | Precondition | Priority | AC |
| --- | --- | --- | --- | --- | --- |
| REQ-POLL-001 | let a participant cast and change a vote in both kinds of poll | Participant | Poll `open` | Must | AC-1, AC-2 |
| REQ-POLL-002 | confirm a stored vote and keep it through failures, reloads and restarts | Participant | Vote sent or stored | Must | AC-3, AC-4 |
| REQ-POLL-003 | lock voting and say so when the poll closes | Participant | Poll `closed` | Must | AC-5 |
| REQ-POLL-004 | give phones results only from the reveal on | Participant | Live poll | Must | AC-6, AC-7 |
| REQ-POLL-005 | show live or hidden results on the big screen | Host, display | Live poll | Must | AC-8, AC-9 |
| REQ-POLL-006 | count votes of active participants only | Host | Participant removed or restored | Must | AC-10 |
| REQ-POLL-007 | show live results in the presenter view, never on the remote | Host | Live poll | Must | AC-11 |
| REQ-POLL-008 | leave scores, standings, quiz and content slides unchanged | All | Mixed session | Must | AC-12 |
| REQ-POLL-009 | be usable by keyboard and screen reader, translated and readable at the set sizes | All | Any poll view | Must | AC-13, AC-14 |
| REQ-POLL-010 | render without a crash when values are missing or unreadable | All | Damaged value | Must | AC-15 |

## Terms

- **Stored vote**: the vote confirmed by an ack or held by `state.me.response`. Only its options have the text mark
  "Your vote".
- **Selected**: an option with `aria-pressed="true"`.
- **Locked**: the options stay readable and focusable, cannot be changed or sent, and are exposed as disabled.
- **Big screen**: the host's window and the display link.
- **Result row**: option text, count, percentage and a bar. Percentage is `count / answered`, rounded to a whole number
  (halves up); the bar length is `count / answered`. With `answered` 0, every row shows 0, "0%" and an empty bar.

## Acceptance Criteria
### AC-1: Vote in a single-choice poll

- Given an open poll with `multiple` `false`, when the participant activates an option, then `respond` is sent once with
  `{ optionIds: [that id] }`. There is no submit button.
- Given the vote is being sent, then that option is selected, the options are locked and "Sending..." shows. With an
  earlier stored vote, "Your vote" stays on that option and "Vote received" is hidden while "Sending..." shows.
- Given a stored vote, when the participant activates another option and the ack is `{ "ok": true }`, then only the new
  option is selected and marked "Your vote".
- Negative: given a stored vote and no alert, when the participant activates the option marked "Your vote", then nothing
  is sent and the vote stays.
- Negative: given a vote is being sent, when the participant activates any option, then nothing is sent.

### AC-2: Vote in a multiple-choice poll

- Given an open poll with `multiple` `true`, then activating an option selects or deselects it and sends nothing. The
  hint "You can choose more than one." and a button "Vote" show.
- Given a selection of 1 to 8 options, when the participant activates "Vote", then `respond` is sent once with exactly the
  selected ids in config order. AC-1's rules for sending apply.
- Given a stored vote, then the button reads "Change vote". It is enabled only when the selection is not empty and differs
  from the stored vote.
- Given a selection that was not sent, when a `state` for the same slide in phase `open` arrives, then the selection is kept.
- Negative: given nothing is selected, then the button is disabled, and activating it sends nothing. A stored vote cannot
  be withdrawn by deselecting everything.
- Negative: given a selection that was not sent, when voting closes, then nothing is sent, and only the options of the
  stored vote are selected, or none. This also holds after a refusal.

### AC-3: The vote is confirmed and kept

- Given a sent vote, when the ack `{ "ok": true }` arrives, then "Vote received" shows and the options are usable again.
  "Vote received" is announced politely once for each accepted vote, also for a changed one.
- Given a stored vote, when the phone reloads or reconnects in phase `open` or `closed`, then the vote is marked and
  "Vote received" shows again, unless "Sending..." or an alert shows.
- Given a stored vote, when the server restarts on the same database, then after the reconnect the participant's
  `state.me.response` holds the vote, `results` count it once, and in phase `open` it can still be changed.
- Negative: given no ack and no `state` with the vote has arrived, then the phone shows neither "Vote received" nor
  "Your vote" for it.
- Polls never show the page's "Answer received".

### AC-4: A failed vote keeps the stored one

- Given a stored vote for A, when a change to B fails, then the existing alert for that error shows, A stays marked "Your
  vote", "Vote received" is not shown while the alert shows, and the options are usable while the poll is open.
- Given phase `open`, then in a single-choice poll the selection returns to A, and in a multiple-choice poll the selection
  is kept, so it can be sent again. In phase `closed`, only the options of the stored vote are selected in both kinds.
- Given an alert shows and the poll is open, when the participant activates any option (single choice) or the button with
  any selection of at least one option (multiple choice), then it is sent, also when it equals the stored vote. The alert
  goes when sending starts.
- Given a change from A to B failed or is pending, when a `state` holds B, then B is marked "Your vote", the alert goes and
  sending ends. A failure of that attempt that arrives later shows no alert.
- Negative: given a change from A to B is pending, when a `state` still holds A, then sending does not end and the options
  stay locked until the attempt finishes.
- Negative: given a change failed, when a `state` for the same slide still holds A, then the alert stays.
- Negative: given a first vote fails, then the alert shows and no option is marked "Your vote".
- Negative: given a vote for an earlier slide fails late, then the poll shows no alert (#98), and it does not lock the
  poll's options (#103 AC-4).

### AC-5: Voting is closed

- Given phase `closed`, when a participant with a stored vote looks at the phone, then it shows the question, all options,
  the mark "Your vote" and "Voting is closed". The options are locked and there is no "Vote" or "Change vote" button.
- Given the vote button has the focus when voting closes, then the focus moves to the options group and is not lost to the
  page. Focus on an option stays there.
- "Voting is closed" is also what is announced, once. Polls never show or announce "Answers are closed" as the phase text.
- Negative: given phase `closed` and no stored vote, then "Voting is closed" shows and no option is selected or marked.
- Negative: given the host closes the poll while a different vote is on its way, when the ack is `answers_closed`, then the
  existing alert "Answers are closed, so this answer was not counted." shows, and only the options of the earlier vote are
  selected and marked.

### AC-6: Phones get no results before the reveal

- Given a poll in phase `open` or `closed` with votes, when any message reaches a participant, then it holds no `results`,
  no count per option and no `hideResults`. This covers acks, first connects, reconnects, vote changes, removals and
  messages after a restart, with `hideResults` on and off.
- Given the reveal, when the phase becomes `results`, then every connected participant, also one who did not vote, receives
  `results` after the `state`. A participant who connects later receives them after the first `state`.
- Negative: given the host leaves the unrevealed poll and returns to it, then participants still receive no results.

### AC-7: Results on the phone

- Given the reveal and `results`, then the phone shows the question, one result row per option in config order, and
  "Votes: {n}" with `results.answered`. The options of the stored vote are marked "Your vote".
- The existing "Results are in" is announced politely once at the reveal. Later changes of the numbers update the page and
  are not announced.
- There are no option buttons after the reveal. Given an option or the vote button had the focus, then the focus moves to
  the results and is not lost to the page.
- Given the page is reloaded after the reveal, or the host returns to the poll, then the same results and marks show.
- Negative: given `results` have not arrived yet, then each option shows "-" without a bar, until they arrive.
- Negative: given the participant did not vote, then the rows show and none is marked.

### AC-8: Live results on the big screen

- Given `hideResults` is `false`, when the poll is `open`, `closed` or in `results`, then the big screen shows the question,
  the image if there is one, one result row per option in config order, and "Votes: {n}".
- Given a vote is stored, changed or taken out, when the next `results` event arrives, then counts, percentages, bars and
  "Votes" follow it without a reload.
- Given a multiple-choice poll in which Ada chose A and B and Grace chose B, then A shows 1 and "50%", B shows 2 and
  "100%", and "Votes: 2" shows.
- Negative: given no votes, then every row shows 0, "0%" and an empty bar, and "Votes: 0" shows.
- Negative: given the big screen, when votes arrive, then nothing is announced.

### AC-9: Hidden results on the big screen

- Given `hideResults` is `true` and phase `open` or `closed`, then the big screen shows the question, the image, all options
  and "Votes: {n}", which follows each `results` event.
- Negative: in that state the page holds no bar, no count per option and no percentage, also not in attributes or as
  hidden text.
- Given the reveal, then the big screen shows the same as AC-8 in phase `results`.
- Given the page is reloaded, or the host leaves the slide and returns before the reveal, then the results stay hidden.

### AC-10: Removed participants do not count

- Given a participant voted, when the host removes them while the poll is current, in any phase, then the next `results`
  leave their vote out of `answered` and `counts`, and all views that show results follow. In phase `results` this includes
  the phones.
- Given the participant was removed while another slide was current, when the poll is shown again, then their vote is not
  counted.
- Given the host restores the participant, then their vote counts again.
- Negative: given the removed participant was the only voter, then `answered` and every count are 0.

### AC-11: Presenter view and remote

- Given a live poll, when the presenter view shows it in phase `open`, `closed` or `results`, then it shows one result row
  per option, whatever `hideResults` is. The rows follow each `results` event.
- The remote keeps the slide title, the answer count and its controls, and shows no options or results of the poll.
- Negative: given no `results` have arrived, then each option shows "-" without a bar.
- Negative: given another member or a participant, then they cannot open these views, as today.

### AC-12: Content, quiz and poll in one session

- Given a session with a content, a quiz and a poll slide, when it runs from start to end with votes and answers, then each
  participant's total and rank after the poll are the same as before it, and stored votes have `score` `null`.
- Given a poll follows the last quiz question and that question is revealed, when the host returns to it and sends
  `showStandings` with `podium`, then the ack is `{ "ok": true }` (#104 AC-2). The host button for it is #105.
- Negative: given the poll is current, in any phase, when the host sends `showStandings` with `leaderboard`, then the ack
  is `invalid_command`, and participants receive no `standings` on the poll.
- Negative: given a quiz or content slide, then its views and texts are unchanged, including "Answer received" and "Answers
  are closed".

### AC-13: Keyboard, screen reader and texts

- Given phase `open` or `closed` on the phone, then options are native buttons with `aria-pressed`, in a group named by the
  question. Arrow keys never send a vote.
- Given only a keyboard, then a participant can vote and change the vote in both kinds of poll. The focus stays on the
  option or button used while the vote is sent, confirmed and refused. AC-5 says where it goes when voting closes, AC-7
  when the results show.
- Selected options have an icon or text besides color, and the stored vote has the text "Your vote", which is part of the
  accessible name or description.
- Result rows are a list. Each item gives option text, count and percentage as text, and the bar is hidden from assistive
  technology.
- When a poll opens, "Voting is open" is announced on the phone instead of "Answers are open".
- All new texts come from the translations. Counts and percentages use the number format of the language. Questions and
  options show as plain text.
- Negative: given an option text that contains markup, then every view shows it as text.
- Negative: given color is not visible, then the selection, the stored vote and every result can still be read.

### AC-14: Size and layout

- Given a phone 320 px wide, a question of 200 and 8 options of 100 characters without spaces, then in phases `open` (with
  and without alert), `closed` and `results` nothing scrolls sideways or is cut off. Every option and the vote button are
  at least 44 by 44 px.
- Given a phone of 320 by 568 px with 8 options of 100 characters, when an alert or "Vote received" appears, then it is
  inside the viewport, wherever the participant had scrolled to, and does not cover the element that has focus.
- Given a question of 200 and 8 options of 100 characters in ordinary words (at most 9 letters), when the big screen shows
  them at 1920 by 1080 with the join area, with `hideResults` on and off, in every phase, with and without an image, then
  no text of the slide view (question, options, counts, percentages, "Votes") is cut off or smaller than 32 px (28 px only by the next rule). The image
  gives up its space first, down to nothing.
- This fit is checked first, with a static layout of the longest texts, before the other views are built. If it does not fit,
  these give way in this order: the image, the space between rows and the bar thickness, the question's size down to 32 px,
  then all text of the slide view down to 28 px. Text is never cut off. Going below 32 px is reported in the pull request.
- Text has a contrast of at least 4.5:1, and option borders, selection marks, bars and focus indicators at least 3:1, in
  light and dark theme. Axe reports no violation on phone, big screen and presenter view.
- Negative: given a short question, 2 short options and an image, when the big screen shows them, then the image is visible,
  at least 240 px high at 1920 by 1080.

### AC-15: Unreadable values

- Negative: given a value that is missing or unreadable, when a view renders, then it does not crash and shows:

  | Value | Shown |
  | --- | --- |
  | Question missing or blank | Left out |
  | Options missing, not a list or empty | Left out; the phone offers no vote button |
  | `multiple` missing or not a boolean | Handled as single choice |
  | `hideResults` missing or not a boolean, before the reveal | Handled as `true` on the big screen |
  | Stored vote unreadable | "Vote received" without a mark; the participant can vote again while open |
  | `results` missing or unreadable | "Votes: -"; where rows show, each has "-" without a bar |
  | Count missing for one option | "-" without percentage and bar, for that option |
  | `answered` missing | Big screen and phone: "Votes: -". All views: rows show their count, without percentage and bar |

- Given a page loaded before this version, then #107 AC-8 applies unchanged.

## API Contract

No contract changes. Existing Socket.IO namespace `/live`:

```json
{ "slideId": "7b0c1c0e-3f0e-4b52-9a53-0d7a3a1f8a10", "payload": { "optionIds": ["8c1d2f6a-3b54-4f0e-8a77-1d2e3f4a5b01"] } }
```

Acks of `respond`:

```json
[
  { "ok": true },
  { "ok": false, "error": "not_current_slide" },
  { "ok": false, "error": "answers_closed" },
  { "ok": false, "error": "invalid_response" },
  { "ok": false, "error": "rate_limited" }
]
```

`results` event, to hosts and displays in every phase and to participants only in phase `results`:

```json
{
  "slideId": "7b0c1c0e-3f0e-4b52-9a53-0d7a3a1f8a10",
  "results": { "answered": 3, "counts": { "8c1d2f6a-3b54-4f0e-8a77-1d2e3f4a5b01": 3, "8c1d2f6a-3b54-4f0e-8a77-1d2e3f4a5b02": 0 } }
}
```

- **Validation** (existing): strict `{ optionIds }`, 1 to 8 distinct UUIDs, all options of the slide, exactly one when
  `multiple` is `false`.
- **Authorization** (existing): only an active participant of the session may send `respond`; host commands need
  `session.run` and the host of the session.

## UI Decision Matrix

| Phase | Phone | Big screen, `hideResults` `false` | Big screen, `hideResults` `true` | Presenter view |
| --- | --- | --- | --- | --- |
| `open` | Option buttons; vote button if `multiple` | Rows, "Votes" | Options, "Votes" | Rows |
| `closed` | Locked options, "Voting is closed" | Rows, "Votes" | Options, "Votes" | Rows |
| `results` | Rows, "Votes", own marks | Rows, "Votes" | Rows, "Votes" | Rows |

Phone status, highest first: "Sending...", alert, "Vote received" (stored vote in `open` or `closed`), nothing.

## Codebase Findings

What the approved criteria need beyond new poll views. None makes a criterion impossible.

1. **Hook** (`apps/web/src/hooks/useLiveSession.ts`), AC-4: a `state` that holds the attempted vote ends `pending`, but
   clears `answerError` only for types that keep the first answer, and a later failure of that attempt still sets an
   alert. Both need handling for changeable types. Quiz behavior must stay.
2. **View props** (`AudienceProps`), AC-1 to AC-4: the view gets no sign that an alert shows. It needs one to allow
   resending the stored vote and to hide "Vote received".
3. **Page texts** (`LivePage.tsx`, `useSessionAnnouncement.ts`), AC-3, AC-5, AC-13: "Answer received" and the phase texts
   are fixed for all types. They need a per-type choice with today's texts as default. `answerable` is not yet set for
   polls; it turns on the sticky status area.
4. **`displayConfig`** (`packages/shared/src/slides/poll.ts`), AC-15: it turns a missing or non-boolean `hideResults` into
   `false`, for the display link on the server and for the host's window in the browser. The view would never see the
   damaged value and would show the results. See OQ-1.
5. **`quizResults`** gives no count when `answered` is missing; AC-15 wants the count shown for polls. Quiz stays as is.
6. **`letteredOptions`** stops at 6 options; polls have 8 and no letters.
7. **`bigscreen.css`**, AC-14: polls keep a 240-unit image and cut off long options. Replace both: the image shrinks to
   nothing for long texts and is at least 240 px high for short ones.
8. **Interim #107 tests change**: `PollSlideViews.test.tsx` (no controls, bars or counts; "Answers are open") and
   `e2e/poll-live.spec.ts` (`expectPollTexts`, no buttons, "Answers are closed").
9. **Engine**: removal, restore, return to a slide, reveal, restart and standings rules already match AC-3, AC-6, AC-10
   and AC-12 by reading; the integration tests must prove it. `socket-poll.spec.ts` already covers disclosure on first
   connects, reveal, changed votes, `score` `null` and one removal.

## Assumptions

- ASSUMPTION-1 (AC-5, AC-13; gap: host views): the presenter view and the remote also use "Voting is open" and "Voting is
  closed" as phase text and announcement for polls, because AC-5 says "never". "Answers: {n}", "Close answers" and the
  alert texts stay.
- ASSUMPTION-2 (AC-15; gap: where the default is applied): `displayConfig` hides unless `hideResults` is exactly `false`,
  and the view does the same with what it receives. Saving still defaults a missing value to `false` (#107 AC-2).
- ASSUMPTION-3 (Terms; gap: rounding): the percentage is `Math.round(count * 100 / answered)`, so that 29 of 200 gives 15%.
- ASSUMPTION-4 (AC-15; gap: blank option text): an option with a blank text is left out of all live views, as since #107.
- ASSUMPTION-5 (AC-13, AC-15; gap: no question): without a question the options group and the result list have no name from
  it, as the lists today; axe must still pass.
- ASSUMPTION-6 (AC-4; gap: resending the stored vote): when a resent vote for A fails and a `state` holds A, the alert
  goes, because the state holds the attempted vote. The alert stays only for a failed change.
- ASSUMPTION-7 (AC-3; gap: repeated `state`): a `state` or reconnect that repeats a vote already shown as received does not
  announce it again. A page load may.
- ASSUMPTION-8 (AC-7; gap: image): the phone shows no image for polls, as today.
- ASSUMPTION-9 (AC-14; gap: size unit): px sizes on the big screen are measured at 1920 by 1080 and scale with the screen.
- ASSUMPTION-10 (AC-2): "disabled" for the vote button means `aria-disabled` with a click that does nothing, so that the
  focus stays on it as AC-13 asks.

## BDD Scenarios

```gherkin
Feature: Vote in a poll and see the results live

  # AC-1
  Scenario: Vote and change the vote in a single-choice poll
    Given an open single-choice poll with options A and B
    And Ada's stored vote is A
    When Ada activates B and the ack is ok
    Then respond was sent once with only B
    And only B is selected and marked "Your vote"

  Scenario: Activating the stored vote sends nothing
    Given Ada's stored vote is A and no alert shows
    When Ada activates A
    Then nothing is sent and A stays marked "Your vote"

  Scenario: Options are locked while a vote is sent
    Given Ada's stored vote is A and her vote for B is being sent
    When Ada activates any option
    Then nothing is sent
    And "Sending..." shows, B is selected and A is marked "Your vote"

  # AC-2
  Scenario: Vote for several options
    Given an open multiple-choice poll with options A, B and C
    When Ada selects C and then A and activates "Vote"
    Then respond is sent once with A and C in config order
    And after the ok ack the button reads "Change vote" and is disabled

  Scenario: An empty selection cannot be sent
    Given Ada's stored vote is A in a multiple-choice poll
    When Ada deselects A and activates "Change vote"
    Then nothing is sent and A stays marked "Your vote"

  Scenario: An unsent selection survives a state but not the closing
    Given Ada's stored vote is A and she has also selected B without sending
    When a state for the same slide in phase open arrives
    Then A and B are selected
    When the host closes the poll
    Then only A is selected and nothing was sent

  # AC-3
  Scenario: A vote is confirmed once and survives a reload
    Given Ada has sent a vote for A
    When the ok ack arrives
    Then "Vote received" shows and is announced once
    When Ada reloads the page
    Then A is marked "Your vote" and "Vote received" shows

  Scenario: A vote survives a server restart
    Given Ada's stored vote is A in an open poll
    When the server restarts on the same database and Ada reconnects
    Then her state holds A and the results count it once
    And she can change the vote to B

  Scenario: An unconfirmed vote is not claimed
    Given Ada has sent a first vote and no ack or state has arrived
    Then neither "Vote received" nor "Your vote" shows

  # AC-4
  Scenario Outline: A failed change keeps the stored vote
    Given Ada's stored vote is A in an open <kind> poll
    When her change to B fails
    Then the existing alert shows, A is marked "Your vote" and "Vote received" is hidden
    And <selection> is selected

    Examples:
      | kind            | selection |
      | single-choice   | A         |
      | multiple-choice | B         |

  Scenario: The stored vote can be resent while an alert shows
    Given Ada's stored vote is A and the alert of a failed change shows
    When Ada activates A
    Then the alert goes and A is sent

  Scenario: A state with the attempted vote settles the attempt
    Given Ada's change from A to B is pending
    When a state holds B and the attempt fails afterwards
    Then B is marked "Your vote" and no alert shows

  Scenario: A state with the old vote settles nothing
    Given Ada's change from A to B is pending
    When a state still holds A
    Then the options stay locked and "Sending..." shows

  Scenario: A late failure of an earlier slide does not reach the poll
    Given Ada's vote on an earlier slide is pending and the host has moved to the poll
    When that vote fails
    Then the poll shows no alert and its options are usable

  # AC-5
  Scenario: Voting closes with the focus on the vote button
    Given Ada's stored vote is A and the focus is on "Change vote"
    When the host closes the poll
    Then "Voting is closed" shows and is announced once
    And the button is gone, the options are locked and the focus is on the options group

  Scenario: A vote that arrives after closing is refused
    Given Ada's stored vote is A and her vote for B is on its way
    When the host closes the poll and the ack is answers_closed
    Then "Answers are closed, so this answer was not counted." shows
    And only A is selected and marked

  # AC-6
  Scenario Outline: No message to a phone holds results before the reveal
    Given a poll with hideResults <hidden> and votes
    When participants vote, change, reconnect, see a removal and return after a restart in phases open and closed
    Then no message to a participant holds results, counts or hideResults

    Examples:
      | hidden |
      | on     |
      | off    |

  Scenario: Every participant receives the results at the reveal
    Given Ada voted and Grace did not
    When the host reveals the results
    Then both receive the results after the state
    And a participant who connects later receives them after the first state

  Scenario: Leaving and returning does not reveal
    Given an unrevealed poll with votes
    When the host leaves the slide and returns
    Then participants receive no results

  # AC-7
  Scenario: The phone shows the results
    Given Ada voted for A and the focus is on option A
    When the host reveals the results
    Then the phone shows one row per option, "Votes: 1" and A marked "Your vote"
    And there are no option buttons and the focus is on the results

  Scenario: Results are late and the participant did not vote
    Given Grace did not vote
    When the phase becomes results before the results arrive
    Then each option shows "-" without a bar and none is marked

  # AC-8
  Scenario: The big screen follows the votes of a multiple-choice poll
    Given hideResults is off
    When Ada votes for A and B and Grace votes for B
    Then A shows 1 and "50%", B shows 2 and "100%", and "Votes: 2" shows
    And nothing is announced

  Scenario: The big screen without votes
    Given hideResults is off and nobody voted
    Then every row shows 0, "0%" and an empty bar, and "Votes: 0" shows

  # AC-9
  Scenario: Hidden results stay hidden until the reveal
    Given hideResults is on and the poll is open or closed with votes
    When the big screen is reloaded, or the host leaves and returns
    Then it shows the options and the number of votes
    And the page holds no bar, count per option or percentage, visible or hidden
    When the host reveals the results
    Then the result rows show

  # AC-10
  Scenario Outline: A removed participant does not count
    Given only Ada voted
    When the host removes Ada <when>
    Then answered and every count are 0
    When the host restores Ada
    Then her vote counts again

    Examples:
      | when                                                   |
      | while the poll is open                                 |
      | while the poll is closed                               |
      | while the results show                                 |
      | while another slide is current, then shows the poll    |

  # AC-11
  Scenario: The presenter view shows results that the big screen hides
    Given hideResults is on and the poll is open
    When a vote arrives
    Then the presenter view shows count, percentage and bar per option
    And the remote shows the title, the answer count and no options

  Scenario: The presenter view before any results
    Given no results have arrived
    Then each option in the presenter view shows "-" without a bar

  Scenario: Others cannot open the host views
    Given another member or a participant
    When they open the presenter view or the remote
    Then they are refused as today

  # AC-12
  Scenario: A poll does not change the standings
    Given a session with a content, a quiz and a poll slide, and the quiz revealed
    When participants vote in the poll and the host returns to the quiz
    Then every total and rank is the same as before and stored votes have score null
    And showStandings with podium is acked ok

  Scenario: No standings on a poll
    Given the poll is current in any phase
    When the host sends showStandings with leaderboard
    Then the ack is invalid_command and participants receive no standings

  Scenario: Quiz texts are unchanged
    Given a quiz slide with a stored answer
    When the host closes the answers
    Then "Answer received" and "Answers are closed" show

  # AC-13
  Scenario: Vote with only the keyboard
    Given an open poll of either kind
    When Ada votes and changes her vote with Tab, Enter and Space
    Then the focus stays on the control she used
    And pressing arrow keys sends nothing

  Scenario: Markup in an option is text
    Given an option "<b>Sea</b>"
    Then the phone, big screen and presenter view show it literally

  # AC-14
  Scenario: The longest texts fit the big screen
    Given a question of 200 and 8 options of 100 characters in ordinary words
    When the big screen shows them at 1920 by 1080 with the join area
    Then no text of the slide view is cut off or smaller than the allowed size

  Scenario: The longest unbroken texts on a small phone
    Given a 320 px wide phone and the longest texts without spaces
    Then nothing scrolls sideways or is cut off in any phase
    And at 320 by 568 px an alert is in the viewport and does not cover the focus

  Scenario: A short poll keeps its image
    Given a short question, 2 short options and an image
    Then the image on the big screen is at least 240 px high

  # AC-15
  Scenario: Damaged settings
    Given a poll whose multiple and hideResults are missing
    Then the phone handles it as single choice
    And both big screens hide the results until the reveal

  Scenario: Damaged results
    Given results without answered
    Then the rows show their count without percentage and bar
    And the phone and big screen show "Votes: -"

  Scenario: An unreadable stored vote
    Given an open poll and a stored vote that cannot be read
    Then "Vote received" shows without a mark and the participant can vote again
```

## Test Awareness Matrix

| Category | Applicable? | What to test, why, and what to watch out for |
| --- | --- | --- |
| **Unit Tests (Backend and shared)** | Required | `displayConfig` with a missing or non-boolean `hideResults` (AC-15). Update the #107 test that expects `false` for a damaged config. |
| **Unit Tests (Frontend)** | Required | Voting states of both kinds, hook settling and late failures, closing, focus moves, announcements (AC-1 to AC-5, AC-7, AC-13); rows, percentages and rounding, hidden results without traces in the DOM (AC-8, AC-9, AC-11); every AC-15 row; quiz and content regressions (AC-12). Watch out: change the hook for changeable types only. |
| **API Integration Tests** | Required | Real sockets, the server's own registry: restart (AC-3), disclosure over all listed messages with `hideResults` on and off, leave and return (AC-6), removal in each phase and from another slide, restore, only voter (AC-10), mixed session, `podium` and `leaderboard` acks (AC-12). Watch out: check raw messages; `results` are throttled by 250 ms, so wait for events, not time. |
| **E2E / Playwright Tests** | Required | Vote, change, close, reveal across phone, both big screens and presenter; hidden results; reload; keyboard-only voting; phone 320 px and 320 by 568; big screen 1920 by 1080 (AC-1 to AC-9, AC-11, AC-13, AC-14). Watch out: wait for command acks; leave the three-participant journeys and lost-connection journeys to #109. |
| **Accessibility (WCAG 2.1 AA)** | Required | Unit and E2E: axe on phone, big screen and presenter in light and dark theme, `aria-pressed`, group and list names, focus, single announcements, contrast 4.5:1 and 3:1, use without color (AC-5, AC-7, AC-13, AC-14). Watch out: axe does not check 3:1 for borders and bars; extend `theme.test.ts` or measure. |
| **Translations / i18n** | Required | Unit: new texts through `t()` and the pseudo-language test; numbers and percentages in the language's format (AC-13). Watch out: "Your answer" and other quiz texts must not be reused for polls. |
| **Role-Based / Authorization** | Required | Integration: phones get no results before the reveal, removed participants do not count (AC-6, AC-10). Refusal of other members and participants is covered by existing session tests; keep them passing (AC-11). No permission changes. |
| **Security (OWASP)** | Required | Unit and E2E: markup in question and options shows as text in every view (AC-13). Integration: no disclosure before the reveal (AC-6). Existing tests cover payload validation and logs without poll content. |

## Open Questions

Blocking: none.

- **OQ-1** (Non-blocking, AC-15): the merged `displayConfig` turns an unreadable `hideResults` into `false`, and a #107 unit
  test expects that, while AC-15 wants the results hidden. Taken: change `displayConfig` and that test (ASSUMPTION-2). This
  touches the shared slide type, not the live engine. Alternative: change only the view, which then never sees the damaged
  value in a real session.
- **OQ-2** (Non-blocking, AC-5): do the presenter view and the remote also use the voting phase texts? Taken: yes
  (ASSUMPTION-1). Alternative: only the phone.

## Discovered Requirements

None.
