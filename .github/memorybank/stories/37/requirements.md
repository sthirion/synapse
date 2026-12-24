# Requirements: 37 — Answers, results and feedback

Mode: Approved AC (`/story start --auto`). Scope: backend. Tracker verdict: **Not needed**.

The acceptance criteria below are copied verbatim from `context.md`. Everything after them is derived from the criteria
and the current code (#36 is merged). Where a derived section and a criterion differ, the criterion wins.

## Requirements

All requirements trace to tracker story 37. Precondition for each: an active session held by `SessionManager`.

| ID | The system shall | Actor | Priority | AC |
| --- | --- | --- | --- | --- |
| REQ-LIVE-013 | check each `respond` in one fixed order, store a valid answer and only then confirm it | Participant | Must | AC-1 |
| REQ-LIVE-014 | show a participant their own stored answer in `state`, and nobody else's | Participant | Must | AC-2 |
| REQ-LIVE-015 | replace an answer when the slide type allows it, and refuse a second one when it does not | Participant | Must | AC-3 |
| REQ-LIVE-016 | store answers in batches, and before anything that depends on them | Server timer, host | Must | AC-4 |
| REQ-LIVE-017 | never confirm, count or show an answer that is not stored | Participant | Must | AC-5 |
| REQ-LIVE-018 | send hosts throttled numbers of participants and answers | Host | Must | AC-6 |
| REQ-LIVE-019 | send hosts and displays throttled results of the current slide | Host, display | Must | AC-7 |
| REQ-LIVE-020 | send personal feedback and, when the type allows it, shared results on reveal | Participant | Must | AC-8 |
| REQ-LIVE-021 | bring a connecting socket up to date for its role | Host, display, participant | Must | AC-9 |
| REQ-LIVE-022 | take a removed participant's answers out of all results, and count them again on restore | Host | Must | AC-10 |
| REQ-LIVE-023 | contain failures of slide type code and keep private data out of logs and acks | Operator | Must | AC-11 |
| REQ-LIVE-024 | offer answering fixture types to tests only | Developer | Must | AC-12 |

## Acceptance Criteria

Terms: "open" means `phase` is `open` **and** the server time is before `deadline` (or there is no deadline). An
"answering slide" has a type with `acceptsResponses: true`. A "waiting" answer is accepted but not yet stored.

### AC-1: Answering

- Given an open slide, when a participant sends `respond` `{ slideId, payload }` with a valid payload, then one `responses`
  row is stored with the session, slide, participant, the payload as parsed by the type's `response` schema, `score` null and
  the server time, and only then the ack is `{ ok: true }`.
- Given a `respond` message, when it arrives, then the first match in this order answers. Rows 1 to 10 store nothing:

| Order | Condition | Ack |
| --- | --- | --- |
| 1 | Over the message limit (#36 AC-16) | `rate_limited` |
| 2 | Socket role is not `participant`, or the participant is removed | `forbidden` |
| 3 | Message fails `respondRequest` | `invalid_response` |
| 4 | The session has ended | `session_ended` |
| 5 | Lobby, or `slideId` is not the current slide (unknown, left or later) | `not_current_slide` |
| 6 | The current slide is not an answering slide | `answers_closed` |
| 7 | Payload fails the type's `response` schema | `invalid_response` |
| 8 | Already answered, and `allowAnswerChange` is `false` | `already_answered` |
| 9 | Already answered with an equal payload, and `allowAnswerChange` is `true` | `{ ok: true }`, nothing changes |
| 10 | Not open | `answers_closed` |
| 11 | None of these | Accepted: `{ ok: true }` once stored |

- Given rows 8 and 9, when they compare, then "already answered" and "equal payload" refer to the participant's latest accepted
  answer for the slide, waiting or stored. When it is waiting, the ack is sent after it is stored (AC-5 when that fails).
- Given the checks, when they run, then there is no `await` between row 4 and accepting the answer, and the time that
  counts is when the server handles the message, not when it stores the answer.
- Given a deadline, when an answer is handled 1 ms before it, then it is accepted; at the deadline or later it is
  `answers_closed`, even while `phase` is still `open` because writing the closed state failed (#36 AC-10).
- Given a `respond` without an ack callback, when it arrives, then it is handled the same way and no result is sent.
- Negative: given a refused answer, when the ack is sent, then the socket stays connected, except for a removed participant,
  who is disconnected.

### AC-2: My answer in `state`

- Given a participant view, when it is built, then `me.response` is that participant's stored payload for the current slide,
  or `null` when there is none. It is right on connect, after a reload, and when the host returns to a slide.
- Given a stored answer, when it is acked, then no `state` is sent and `seq` does not change.
- Negative: given any payload sent to another participant or a display, when it is read, then `me.response` of this
  participant is not in it.

### AC-3: Changing an answer

- Given `allowAnswerChange` is `true` and the slide is open, when a participant sends another valid payload, then the same row
  gets the new payload and `updated_at`, `submitted_at` stays, the ack is `{ ok: true }`, and the results count the new
  answer instead of the old one. `counts.responses` does not change.
- Given two answers of one participant arrive while the first is waiting, when change is allowed, then the last one is
  stored and both get `{ ok: true }`.
- Negative: given two answers of one participant arrive at the same time, for example from two tabs, when change is not
  allowed, then the first is stored, and the second gets `already_answered` after the first is stored.
- Negative: given change is allowed but the slide is not open, when a different payload is sent, then the ack is
  `answers_closed` and the stored answer stays.

### AC-4: Batches

- Given waiting answers in a session, when 25 ms have passed since the first one, or 100 are waiting, whichever is first,
  then they are stored in one transaction and each participant gets their own ack after it.
- Given 200 participants answer, when all answers are handled at the same moment, then exactly 2 transactions store them; when
  they are spread evenly over one second, at most 40 do. In both cases 200 rows are stored and 200 acks `{ ok: true }` sent.
- Given waiting answers, when the server is about to change slide or phase (a command or a deadline), remove or restore
  someone, end the session, or build the first `state` of a connecting participant, then it stores the waiting answers
  first. So an accepted answer is always in the results and feedback of a reveal.
- Given the session ends or a participant is removed, when their answer was waiting, then the ack is sent before `ended` or
  `removed`.
- Negative: given no waiting answers, when time passes, then no transaction runs.

### AC-5: Answers that cannot be stored

- Given a batch fails, when the server handles it, then it stores each answer of the batch once on its own, so one bad
  answer does not lose the others.
- Negative: given an answer still fails, when the server gives up, then it sends no ack, the answer is not in memory,
  counts or results, and the error is logged. The participant can send it again (the client does so once after 5 seconds).
- Negative: given an answer that others wait for (AC-1 rows 8 and 9, AC-3), when storing it fails, then those messages get no
  ack either and nothing is stored for them. The participant counts as not having answered and can send again.
- Negative: given change is allowed and an answer is stored, when storing its replacement fails, then the earlier answer stays
  in the database, memory, counts, results and `me.response`, and the replacement gets no ack.
- Negative: given storing the waiting answers fails before a command (AC-4), when the command runs, then it continues by
  its own rules (#36 AC-7).
- Negative: given the server closes, when answers are waiting, then the timers are cleared and nothing uses the closed
  database. Storing them first is #38.

### AC-6: `counts`

- Given a host, when `counts` is sent, then `participants` is the number of active participants (as in `participants`,
  #36 AC-12) and `responses` the number of active participants with a stored answer for the current slide. In the lobby and
  on a slide without answers, `responses` is 0.
- Given a stored first answer, a join, a removal or a restore, when a number changes, then hosts get `counts` within 250 ms,
  at most once per 250 ms per session, and the last one sent has the final numbers.
- Given the slide changes (`start`, `next`, `prev`, `goTo`), when hosts get the new `state`, then `counts` for the new slide
  follows within 250 ms, also when both numbers are the same as before. No `counts` with the numbers of the old slide
  arrives after that `state`.
- Negative: given nothing changed, or a changed answer (AC-3), when time passes, then no `counts` is sent. Displays and
  participants never get `counts`.

### AC-7: `results` for hosts and displays

- Given an answering slide is current, when an answer is stored or changed, then hosts and displays get `results`
  `{ slideId, results }`, in any phase, within 250 ms, at most once per 250 ms per session, and the last one sent has every
  stored answer. `results` is what the type's aggregator returns.
- Given an answering slide becomes current, for the first time or again, when the new `state` is sent, then `results` for it
  follows within 250 ms, also with no answers yet.
- Given the host leaves a slide, when a `results` for it was still due, then it is not sent. Returning sends it.
- Negative: given the results are the same as the last ones sent for this slide, when an answer is stored, then no `results`
  is sent.
- Negative: given the lobby or a slide without answers, when anything happens, then no `results` is sent.

### AC-8: Reveal: `feedback` and shared `results`

- Given a type with `feedback`, when `phase` becomes `results`, then after the `state` each participant with a stored answer
  gets `feedback` `{ slideId, feedback }` made from their own answer, on every one of their connected sockets.
- Given `shareResultsWithAudience` is `true`, when `phase` becomes `results`, then all participants, also those without an
  answer, get `results` within 250 ms, even when hosts already had the same results. While the phase is `results`, later
  changes (AC-10) reach them by the rules of AC-7.
- Given the host returns to a slide in phase `results`, when participants get the `state`, then they get their `feedback` and
  any shared `results` again, because they may have connected since.
- Negative: given a participant without an answer, or a type without `feedback`, when results are revealed, then no `feedback`
  is sent to them.
- Negative: given `shareResultsWithAudience` is missing or `false`, or the phase is not `results`, when results change, then
  no participant gets `results`.
- Negative: given `feedback` of one participant, when it is sent, then no other participant, host or display gets it.
- Negative: given `revealResults` has no effect because the phase is already `results` (#36 AC-9), when it runs, then
  nothing is sent.

### AC-9: On connect

- Given a socket connects or reconnects, when it has received its `state` (and `participants`, #36 AC-3), then it gets the
  events below at once. They go to that socket only and are outside the 250 ms limits:

| Role | Event | When |
| --- | --- | --- |
| Host | `counts` | Always, also in the lobby |
| Host, display | `results` | The current slide is an answering slide, in any phase, also with no answers |
| Participant | `feedback` | Phase is `results`, the type has `feedback`, and they answered |
| Participant | `results` | Phase is `results` and `shareResultsWithAudience` is `true` |

- Negative: given a participant connects in phase `open` or `closed`, when they get their `state`, then neither `feedback` nor
  `results` follows.

### AC-10: Remove and restore

- Given a participant with answers, when the host removes them, then their answers leave the results of **every** slide,
  their rows stay stored, and `counts` and `results` for the current slide are updated by the rules of AC-6 and AC-7.
- Given a removed participant, when the host restores them, then all their stored answers count again, also on closed
  slides, and `me.response` shows them after reconnecting.
- Given a slide left earlier, when the host returns to it after a removal or restore, then its results reflect that.
- Negative: given a removed or restored participant without answers, when the command runs, then `results` is not sent.

### AC-11: Failures and privacy

- Given an aggregator that throws, when an answer is stored, then the answer stays stored, the ack is `{ ok: true }`, the
  error is logged, no new `results` is sent, and the session keeps running.
- Given `createAggregator`, `add`, `remove` or `results()` throws when a slide is entered, someone is removed or restored, or a
  socket connects, when that action runs, then it still succeeds: the command is acked `{ ok: true }`, `state`, `participants`
  and `counts` are sent as usual, the error is logged, and no `results` is sent for that slide.
- Given `feedback` throws for one participant, when results are revealed, then that participant gets none and all others get
  theirs.
- Given a rejected or stored answer, when it is logged, then the line holds only event, result code, and session, slide and
  participant ids or a batch size.
- Negative: given any log line of this story, when it is read, then it has no payload, feedback, results or nickname. No ack
  has validation details.

### AC-12: Fixture slide types

- Given the server tests, when they need an answering slide, then `apps/server/test/fixtures/slide-types.ts` offers fixture
  types that cover: change allowed and not allowed, results shared and not shared, with and without `feedback`, with a time
  limit, and with a config secret.
- Given a test, when it starts the app or the real server, then it can pass its own slide registry, which presentations,
  session start and the runtime all use.
- Negative: given a server started without that option, when its slide types are read, then only `content` is there and no
  environment variable adds a fixture type.

## Contract Reference

The schemas already exist in `packages/shared/src/live/` (`socket.ts`, `events.ts`, `views.ts`) and need no change:
`respondRequest`, `LiveErrorCode` (all codes of AC-1), `liveAck`, `countsEvent`, `resultsEvent`, `feedbackEvent` and
`me.response`. The slide type contract (`acceptsResponses`, `allowAnswerChange`, `createAggregator`, `feedback`,
`shareResultsWithAudience`) is in `packages/shared/src/slides/live.ts`. The `responses` table and its unique index
(`participant_id`, `slide_id`) exist too, so no migration is needed.

`respond` payload, acks and events (`payload`, `results` and `feedback` have the shape the slide type defines):

```json
{ "slideId": "6f1c1c0e-6f0b-4a53-9d3c-0b7f3a1f2a10", "payload": { "choice": 2 } }
```

```json
{ "ok": true }
```

```json
{ "ok": false, "error": "already_answered" }
```

```json
{
  "counts": { "participants": 12, "responses": 7 },
  "results": { "slideId": "6f1c1c0e-6f0b-4a53-9d3c-0b7f3a1f2a10", "results": { "votes": [3, 4] } },
  "feedback": { "slideId": "6f1c1c0e-6f0b-4a53-9d3c-0b7f3a1f2a10", "feedback": { "correct": true } }
}
```

The last block lists three separate events by name, not one message.

Input limits: `slideId` is a UUID, `payload` is any JSON value (a missing one is refused), unknown keys are refused, a
message is at most 16,384 bytes, and `respond` shares the limit of 20 messages per rolling second per socket (#36 AC-16).

Authorization:

| Actor | `respond` | `counts` | `results` | `feedback` |
| --- | --- | --- | --- | --- |
| Host | `forbidden` | Yes | Yes | Never |
| Display | `forbidden` | Never | Yes | Never |
| Active participant | Allowed | Never | Only when shared and phase is `results` | Own only |
| Removed participant | `forbidden`, then disconnected | Never | Never | Never |

## BDD Acceptance Test Scenarios

```gherkin
Feature: Answers, results and feedback

  Background:
    Given a live session with a connected host, a display and the participants Ada and Grace
    And the current slide is an open answering slide unless a scenario says otherwise

  # AC-1
  Scenario: A valid answer is stored and then confirmed
    When Ada sends respond with a valid payload
    Then one responses row holds the session, slide, Ada, the parsed payload, a null score and the server time
    And Ada gets the ack ok only after that row is stored

  Scenario Outline: A refused answer gets the code of the first matching check
    Given <situation>
    When the socket sends respond
    Then the ack error is "<code>"
    And no responses row is added or changed

    Examples:
      | situation                                                      | code              |
      | Ada's socket has sent 20 messages in the last second           | rate_limited      |
      | the socket is a host                                           | forbidden         |
      | the socket is a display                                        | forbidden         |
      | the message has no payload                                     | invalid_response  |
      | the message has an unknown key                                 | invalid_response  |
      | the session has ended                                          | session_ended     |
      | the session is in the lobby                                    | not_current_slide |
      | slideId is a slide the host has left                           | not_current_slide |
      | slideId is an unknown UUID                                     | not_current_slide |
      | the current slide is a content slide                           | answers_closed    |
      | the payload fails the response schema of the type              | invalid_response  |
      | Ada has answered and change is not allowed                     | already_answered  |
      | the host has closed the answers and Ada has not answered       | answers_closed    |

  Scenario Outline: The earlier check wins when two apply
    Given <first> and <second>
    When the socket sends respond
    Then the ack error is "<code>"

    Examples:
      | first                              | second                              | code              |
      | the message limit is reached       | the socket is a host                | rate_limited      |
      | the socket is a host               | the message is malformed            | forbidden         |
      | the message is malformed           | the session has ended               | invalid_response  |
      | the slide is not the current one   | the payload is invalid              | not_current_slide |
      | the payload is invalid             | the slide is closed                 | invalid_response  |
      | Ada answered, change not allowed   | the slide is closed                 | already_answered  |

  Scenario Outline: The deadline decides by the time the answer is handled
    Given the slide has a deadline and writing the closed state fails
    When Ada's answer is handled <moment>
    Then the ack is <ack>

    Examples:
      | moment                    | ack            |
      | 1 ms before the deadline  | ok             |
      | exactly at the deadline   | answers_closed |
      | 1 ms after the deadline   | answers_closed |

  Scenario: Repeating the same answer changes nothing
    Given change is allowed and Ada's answer is stored
    When Ada sends an equal payload, also after the slide has closed
    Then the ack is ok
    And updated_at, counts and results do not change

  Scenario: An answer without an ack callback is still stored
    When Ada sends respond without a callback
    Then her answer is stored and nothing is sent back to her

  Scenario: A removed participant's late message is refused
    Given Ada was removed while her message was queued
    When the server handles her respond
    Then nothing is stored and her socket is disconnected

  # AC-2
  Scenario: A participant sees their own answer after a reload and on return to the slide
    Given Ada's answer is stored
    When Ada reconnects, or the host leaves the slide and returns
    Then me.response in her state is the stored payload

  Scenario: Confirming an answer sends no state
    When Ada's answer is stored and acked
    Then nobody gets a state and seq is unchanged

  Scenario: An answer never reaches another audience member
    Given Ada's payload has a marker text
    When Grace and the display receive every event up to and after the reveal
    Then no state sent to them has the marker, and me.response of Grace is null

  # AC-3
  Scenario: Changing an answer replaces it
    Given change is allowed and Ada's answer A is stored
    When Ada sends answer B
    Then the same row has payload B, a new updated_at and the old submitted_at
    And results count B and not A, and no counts event is sent

  Scenario: The last of two waiting answers is stored
    Given change is allowed and Ada's answer A is waiting
    When Ada sends answer B
    Then one row with payload B is stored and both messages get ok

  Scenario: Two tabs answer at once and change is not allowed
    When Ada sends answer A and answer B from two sockets at the same moment
    Then A is stored
    And the second message gets already_answered after A is stored

  Scenario: A different answer after closing is refused
    Given change is allowed, Ada's answer A is stored and the slide is closed
    When Ada sends answer B
    Then the ack error is answers_closed and the row still has A

  # AC-4
  Scenario: A single answer is stored after 25 ms
    Given one answer is waiting
    When 24 ms have passed
    Then no transaction has run and no ack is sent
    When 25 ms have passed
    Then one transaction has stored it and the ack is sent

  Scenario: The 100th waiting answer stores the batch at once
    Given 99 answers are waiting
    When one more is accepted before 25 ms have passed
    Then one transaction stores 100 rows and each participant gets their own ack

  Scenario Outline: 200 answers need few transactions
    When 200 participants answer <spread>
    Then <transactions> store 200 rows and 200 acks are ok

    Examples:
      | spread                       | transactions            |
      | at the same moment           | exactly 2 transactions  |
      | spread evenly over 1 second  | at most 40 transactions |

  Scenario Outline: Waiting answers are stored before the session moves on
    Given Ada's answer is waiting
    When <event>
    Then her answer is stored and acked before <effect>

    Examples:
      | event                                   | effect                         |
      | the host reveals the results            | the new state is sent          |
      | the host moves to the next slide        | the new state is sent          |
      | the deadline passes                     | the closed state is sent       |
      | the host removes Ada                    | Ada gets removed               |
      | the host restores another participant   | the restore is stored          |
      | the host ends the session by command    | Ada gets ended                 |
      | the host ends the session over HTTP     | Ada gets ended                 |
      | Ada connects a second tab               | that tab gets its first state  |

  Scenario: Nothing waiting means no transaction
    Given no answer is waiting
    When 1 second passes
    Then no response transaction has run

  # AC-5
  Scenario: One bad answer does not lose the batch
    Given a batch of 3 answers in which only Ada's cannot be written
    When the batch is stored
    Then the 2 others are stored and acked
    And Ada gets no ack, is not in counts or results, and the error is logged
    And Ada can send her answer again and gets ok

  Scenario: Messages that wait for a failed answer get no ack
    Given Ada's first answer is waiting and a second message of hers depends on it
    When storing the first answer fails twice
    Then neither message gets an ack and no row exists for Ada

  Scenario: A failed replacement keeps the earlier answer
    Given change is allowed and Ada's answer A is stored
    When storing her answer B fails twice
    Then B gets no ack
    And the row, results, counts and me.response still show A

  Scenario: A command runs although the waiting answers could not be stored
    Given Ada's answer is waiting and cannot be written
    When the host reveals the results
    Then the host gets ok, the phase is results and Ada gets no feedback

  Scenario: Closing the server drops waiting answers without an error
    Given an answer is waiting
    When the server closes and 25 ms pass
    Then no timer fires and the closed database is not used

  # AC-6
  Scenario: Hosts get the numbers at most once per 250 ms
    When 10 participants answer within 100 ms
    Then hosts get at most one counts event per 250 ms and the last one has responses 10

  Scenario: A slide change always sends counts for the new slide
    Given a counts event for the old slide is due
    When the host moves to a slide nobody has answered
    Then counts with responses 0 follows the new state within 250 ms
    And no counts with the old numbers arrives after that state

  Scenario: Only hosts get counts, and only when a number changes
    Given change is allowed and Ada's answer is stored
    When Ada changes her answer and 500 ms pass
    Then no counts event is sent, and the display and participants have never received one

  # AC-7
  Scenario: Hosts and displays see results as answers arrive
    When 10 participants answer within 100 ms
    Then hosts and displays get at most one results event per 250 ms
    And the last one is the aggregator's result over all 10 answers

  Scenario: Entering an answering slide sends empty results
    When the host enters an answering slide nobody has answered
    Then hosts and displays get results for it within 250 ms after the state

  Scenario: Results due for a slide the host leaves are not sent
    Given results for the current slide are due
    When the host moves on
    Then no results with the old slideId arrive after the new state
    When the host returns
    Then results with every stored answer are sent

  Scenario: Unchanged results and slides without answers send nothing
    Given the aggregator returns the same results for the next answer
    When that answer is stored, or the host moves to a content slide
    Then no results event is sent

  # AC-8
  Scenario: Each participant gets their own feedback on reveal
    Given Ada has answered and is connected with two tabs, and Grace has not answered
    When the host reveals the results
    Then both sockets of Ada get feedback on her answer after the state
    And Grace, the host and the display get no feedback

  Scenario: Shared results reach every participant on reveal
    Given the type shares results and the host already has the latest results
    When the host reveals the results
    Then Ada and Grace both get results within 250 ms

  Scenario: Returning to a revealed slide sends feedback and shared results again
    Given a revealed slide with feedback and shared results that the host has left
    When the host returns to it
    Then Ada gets her feedback and the shared results again after the state

  Scenario: Results that are not shared stay with hosts and displays
    Given the type does not share results
    When answers arrive and the host reveals the results
    Then no participant gets a results event

  Scenario: A second reveal sends nothing
    Given the phase is results
    When the host sends revealResults
    Then the host gets ok and nobody gets state, feedback or results

  # AC-9
  Scenario Outline: A connecting socket is brought up to date
    Given <situation>
    When a <role> connects
    Then only that socket gets <events> at once after its first events

    Examples:
      | situation                                         | role        | events               |
      | the session is in the lobby                       | host        | counts               |
      | an open answering slide without answers           | host        | counts and results   |
      | an open answering slide without answers           | display     | results              |
      | a revealed slide with feedback and shared results | participant | feedback and results |

  Scenario Outline: A participant connecting before the reveal gets no results
    Given the phase is <phase> and Ada has answered
    When Ada connects
    Then neither feedback nor results follows her state

    Examples:
      | phase  |
      | open   |
      | closed |

  # AC-10
  Scenario: Removing a participant takes their answers out of every slide
    Given Ada has answered slides 2 and 3, and slide 3 is current
    When the host removes Ada
    Then counts and results for slide 3 no longer include her
    And results for slide 2 do not include her when the host returns to it
    And both of her rows are still stored

  Scenario: Restoring a participant counts their answers again
    Given Ada was removed after answering slides 2 and 3, and both are closed
    When the host restores Ada and she reconnects
    Then results of both slides include her answers and me.response shows her answer

  Scenario: Removing someone without answers sends no results
    Given Grace has not answered any slide
    When the host removes or restores Grace
    Then counts is sent and results is not

  # AC-11
  Scenario Outline: A failing slide type does not stop the session
    Given an answering type whose <function> throws
    When <action>
    Then <outcome>
    And the error is logged and no results are sent for that slide

    Examples:
      | function         | action                       | outcome                                              |
      | add              | Ada answers                  | her answer is stored and acked ok                    |
      | createAggregator | the host enters the slide    | the host gets ok, and state and counts are sent      |
      | remove           | the host removes Ada         | the host gets ok, and participants and counts are sent |
      | results          | a display connects           | it gets state and participants and stays connected   |

  Scenario: Failing feedback affects one participant only
    Given feedback throws for Ada's answer and not for Grace's
    When the host reveals the results
    Then Grace gets her feedback, Ada gets none and the error is logged

  Scenario: Logs and acks hold no private data
    Given marker texts in the payload, feedback, results, nickname and a database error
    When answers are stored, refused and fail
    Then no log line has a marker, and each refusal ack has only ok and error

  # AC-12
  Scenario: Tests run the real server with their own slide types
    Given the server is started with the fixture registry
    When a presentation with a fixture slide is created, started and answered
    Then all three steps accept the fixture type

  Scenario: The default server has no fixture type
    Given the server is started without a slide registry
    When its slide types are read
    Then only content is there
    And adding a slide of a fixture type is refused as an unknown type
```

## Test Awareness Matrix

| Category | Applicable? | Notes / What to Test |
| --- | --- | --- |
| **Unit Tests (Backend)** | Required | Vitest `*.test.ts` with fake timers: check order, queue, throttles, aggregates, failures |
| **Unit Tests (Frontend)** | Not Applicable | No web change; the web client starts in #39 |
| **API Integration Tests** | Required | Vitest `*.spec.ts`: real socket clients against a listening server, real SQLite |
| **E2E / Playwright Tests** | Not Applicable | No UI uses the socket yet; #42 covers the journeys |
| **Accessibility (WCAG 2.1 AA)** | Not Applicable | No UI |
| **Translations / i18n** | Not Applicable | The server sends codes, never display text |
| **Role-Based / Authorization** | Required | Integration, plus unit tests for check order: who may answer, who gets which event |
| **Security (OWASP)** | Required | Integration, plus unit tests: input validation, data exposure, logs, limits |
| **Performance / Load** | Recommended | Transaction counts for 200 answers are tested here (AC-4); latency with 500 clients is #43 |

### Details per category

- **Unit Tests (Backend)**
  - What: every row and precedence pair of AC-1; deadline at -1, 0 and +1 ms; flush at 24 and 25 ms and at 99 and 100
    answers; exactly 2 and at most 40 transactions for 200 answers; flush before each trigger of AC-4; batch failure, single
    retry and dependent messages; replacement failure; throttle windows of `counts` and `results`; each throwing aggregator
    function and `feedback`.
  - Why: AC-1, AC-3 to AC-8, AC-10, AC-11. Exact times and transaction counts need a controlled clock.
  - Watch out for: count transactions at the repository, not by timing. Force write failures for one participant with a
    SQLite trigger, as `failStateWrites` in `live-runtime-test-support.ts` does for states.
- **API Integration Tests**
  - What: answer to stored row to ack; order of ack, `state`, `feedback`, `removed` and `ended` on the wire; on-connect
    events per role; reload; two tabs; HTTP end with a waiting answer; remove and restore over several slides; server close
    with waiting answers; the registry option of `startServer`.
  - Why: AC-1 to AC-12 as clients see them.
  - Watch out for: two existing tests use `respond` as their example of an unknown event
    (`socket-limits-logs.spec.ts`, `message-handler.test.ts`). Give the unknown-event tests another event name. Tests that
    list every event a host or display gets on connect now also see `counts` and `results`. Prove "nothing is sent" with
    `pastTimer`, never with a wait for an event.
- **Role-Based / Authorization**
  - What: `respond` from host and display is `forbidden`; a removed participant's queued message is refused; the event table
    under **Contract Reference** for each role.
  - Why: AC-1 row 2, AC-6, AC-8, AC-9.
  - Watch out for: packets that were queued before a disconnect still reach the handler, so the participant's status is read
    from the database on every `respond`, not from the socket's identity.
- **Security (OWASP)**
  - What: malformed, deeply nested, missing and extra input; another participant's answer or feedback never sent; the config
    secret of a fixture type in no audience or display event; marker texts in no log line; acks without validation details.
  - Why: AC-1, AC-2, AC-8, AC-11.
  - Watch out for: a database error can quote the bound values, so only `safeError` output may be logged.
- **Performance / Load**
  - What: response time and event loop delay under 500 participants.
  - Why: AC-4 exists to keep an answer burst cheap; the design targets acks under 300 ms at p95.
  - Watch out for: do not assert wall-clock latency in this story's tests; #43 measures it.

## Assumptions

- **ASSUMPTION-1** (AC-1 rows 2 and 4, a deleted session): when the session row no longer exists, `respond` is answered
  `session_ended`. A missing participant row then is not read as "removed", because deleting a session deletes both.
- **ASSUMPTION-2** (AC-1 row 9, "equal" is not defined): payloads are equal when their parsed values are deeply equal as
  JSON. The order of object keys does not matter; the order of array items does.
- **ASSUMPTION-3** (AC-1, "server time"): on the first store, `submitted_at` and `updated_at` are both the time the message was
  handled. A replacement sets `updated_at` to the time that replacement was handled. When a waiting answer is replaced before
  it is stored, `submitted_at` is the time of the first of the two and `updated_at` that of the last.
- **ASSUMPTION-4** (AC-1 row 1, AC-11 "rejected answer"): `rate_limited` is not logged, as for commands today, so a flood does
  not fill the log. Log lines of rows 2 and 3 have no slide id, because the client's text was not validated yet.
- **ASSUMPTION-5** (AC-2, `null` means "none"): no slide type accepts `null` as a whole answer. The `payload` column is
  `NOT NULL` and `me.response: null` means there is no answer.
- **ASSUMPTION-6** (AC-4 and AC-5, deleted workspaces): a deleted workspace has already lost its session rows when the live
  engine is told. Waiting answers then cannot be stored, so AC-5 applies: no ack, and everyone gets `ended`.
- **ASSUMPTION-7** (AC-4, account deletion): when the workspace survives, `endSessionsOfDeletedUser` stores the end of the
  session before the runtime is told. Its waiting answers are stored and acked before `ended` is sent, which still works
  because the session row exists.
- **ASSUMPTION-8** (AC-11, after a failure): a slide whose aggregator failed sends no `results` until its aggregator is built
  again from the stored answers, which is tried when the slide is entered or a socket connects. `counts` does not
  depend on the aggregator.
- **ASSUMPTION-9** (AC-7 "the same"): results are compared by their JSON value with the last ones sent for the current visit
  to the slide. Results sent to one connecting socket (AC-9) do not count as "sent" for the others.
- **ASSUMPTION-10** (restart, not described): rebuilding a running session after a server restart stays in #38. This story
  only needs the answers of sessions held by the current process.
- **ASSUMPTION-11** (AC-12, fixture file): the current fixture types in `apps/server/src/live/live-runtime-test-support.ts`
  move to `apps/server/test/fixtures/slide-types.ts`, and existing tests import them from there. The folder is outside the
  server's `rootDir` (`src`), so the build does not include it.

## Notes for Implementation

- **Current entry points**: `message-handler.ts` treats `respond` as an unknown event; `views.ts` always sends
  `me.response: null`; `ServerEvent` in `session-runtime.ts` lacks `counts`, `results` and `feedback`;
  `session-repository.ts` has no access to `responses`.
- **HTTP end**: `SessionService.end` writes the ended status before it calls `SessionManager.end`. AC-4 needs the waiting
  answers stored before the end, so the manager has to flush first.
- **Two throttles**: `counts` and `results` each have their own 250 ms window per session, next to the one of
  `participants`. A slide change drops anything due for the old slide.
- **Registry option**: `startServer` and `createAppContext` already accept `slideRegistry`, and the presentation service, session
  start and runtime use it. AC-12 needs the fixture file and tests, and at most small changes here.
- **Dispose**: `SessionRuntime.dispose` runs on both end and server close. On end the queue is flushed first; on server close it
  is dropped.
- **Carried from the #36 review**: `safeError` could also log the driver code from `error.cause`, since Drizzle wraps the
  SQLite error. Log the code only, never the message.

## Discovered Requirements

None. Storing waiting answers at shutdown is already #38, and the load test is #43.

## Open Questions

None. No approved criterion conflicts with the current code.
