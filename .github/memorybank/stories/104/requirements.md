# Requirements: 104 — Leaderboard and podium standings on the server

Scope: backend (`apps/server`, `packages/shared`). Mode: approved AC. The criteria below are copied verbatim from
`context.md`. The screens are #105 and the end-to-end journeys are #106.

## Requirements

| ID | The system shall | Actor | Precondition | Priority | AC |
| --- | --- | --- | --- | --- | --- |
| REQ-LIVE-001 | accept `showStandings` and store and send the view as `state.standings` | Host | Live session, scored slide in `results` | Must | AC-1, AC-3 |
| REQ-LIVE-002 | accept `podium` only on the last scored slide, and tell hosts the accepted views | Host | As above | Must | AC-2 |
| REQ-LIVE-003 | compute totals, times, ranks and order from stored answers | System | Standings are needed | Must | AC-4 |
| REQ-LIVE-004 | send each participant only their own total and rank | System | Scored slide in `results` | Must | AC-5 |
| REQ-LIVE-005 | send standings again after a removal or a restore | Host | Scored slide in `results` | Must | AC-6 |
| REQ-LIVE-006 | keep the view over a restart and load older stored states | System | Active stored session | Must | AC-7 |
| REQ-LIVE-007 | meet the time limit and contain failures of the standings query | System | Live session | Must | AC-8 |
| REQ-LIVE-008 | apply the existing `control` checks and message limit, and log no standings data | Host | Connected socket | Must | Authorization |

## Acceptance Criteria

### AC-1: The host shows the leaderboard

- Given the current slide is scored and in `results`, when a host sends `showStandings` with `leaderboard`, then the
  ack is `{ "ok": true }`, `state.standings` is `leaderboard` for every role with `seq` one higher, and every
  connected host and display then receives `standings` with view `leaderboard` and the first 5 players in the order
  of AC-4.
- Exactly 5 entries are sent, also when the player after the fifth has the same rank. With fewer than 5 players, all
  are sent, including those with total 0.
- Given a host or display connects while standings are shown, then it receives `standings` after its first `state`.
- Showing standings sends participants the new `state` and no `standings`.
- Given the big screen is blank, when the host shows standings, then the command works the same and `blank` stays
  `true`.
- Negative: given the current slide is not scored, or is scored but `open` or `closed`, when a host sends
  `leaderboard`, then the ack is `invalid_command`, and nothing is stored or sent.
- Negative: given the lobby, when a host sends `leaderboard`, then the result is the same.

### AC-2: The podium is for the last scored slide

- Given the current slide is in `results` and is the last scored slide in slide order, when a host sends `podium`,
  then AC-1 applies with view `podium` and the first 3 players. Slides without scores may follow it, and earlier
  scored slides need not be revealed.
- The host can switch between `leaderboard` and `podium` there without hiding first. Each switch is one change.
- Given any host `state`, then `allowedStandings` lists exactly the views that this rule and AC-1 accept at that
  moment, also while one is shown. The `state` of participants and displays has no such field.
- Negative: given a slide whose type cannot be read, then it counts as not scored, for the last scored slide,
  `allowedStandings` and totals. While another slide is current, every `state` and command works as without it.
- Negative: given a later slide is scored, when a host sends `podium`, then the ack is `invalid_command`, and nothing
  is stored or sent, although `leaderboard` is accepted.

### AC-3: Hiding, navigation and refused commands

- Given standings are shown, when a host sends `hidden`, then the ack is `{ "ok": true }`, `state.standings` is
  `hidden`, and no `standings` event is sent.
- Given standings are shown, when `next`, `prev` or `goTo` moves to another slide, then the one resulting `state` has
  the new slide and `standings` `hidden`. Returning later to the revealed slide keeps it `hidden`.
- Given the session is live, when a host sends the view that is already set, `hidden` included, then the ack is
  `{ "ok": true }`, and nothing is stored or sent.
- Given standings are shown, when a navigation command does not change the slide (`next` on the last slide), or the
  host changes the banner, blank or join lock, then the view stays and `standings` is not sent again.
- Negative: given the lobby, when a host sends `hidden`, then the ack is `invalid_command`.
- Negative: given a missing or unknown `view`, or an extra key, when a host sends the command, then the ack is
  `invalid_command`, and nothing is stored or sent.
- Negative: given a participant or display, when it sends `showStandings`, then the ack is `forbidden`, and nothing is
  stored or sent.

### AC-4: Totals and ranks

- Given standings are computed, then a player's total is the sum of their stored `score` over all revealed scored
  slides. No answer, and a stored `score` of `null`, count as 0.
- A player's rank is 1 plus the number of players with a higher total, so equal totals share a rank and the next rank
  is skipped (1, 2, 2, 4).
- Players are listed by rank, then by lower summed `response_ms` over the same slides, then by `nickname_key` in
  ascending code unit order. No answer, and `response_ms` `null`, add 0 to the time.
- Example, with both slides revealed:

  | Player | Slide 1 | Slide 2 | Total | Time | Rank | Position |
  | --- | --- | --- | --- | --- | --- | --- |
  | Ada | 900 in 2000 ms | 600 in 8000 ms | 1500 | 10000 | 1 | 1 |
  | Linus | 700 in 6000 ms | 500 in 9000 ms | 1200 | 15000 | 2 | 3 |
  | Grace | 600 in 4000 ms | 600 in 4000 ms | 1200 | 8000 | 2 | 2 |
  | Ken | No answer | No answer | 0 | 0 | 4 | 4 |

- Negative: given a scored slide that was answered and then left without a reveal, then its scores and times do not
  count. When the host returns and reveals it, they count from then on.
- Negative: given a removed participant, then they have no entry and no effect on ranks, times or `players`.
- Revealing or visiting a slide again never counts it twice.

### AC-5: A participant's own standing

- Given a scored slide, when it enters `results`, then every connected participant, also one who did not answer,
  receives `standings` with their own `total`, `rank` and `players` (the number of players), after that `state`. The
  same happens when the host returns to a revealed scored slide.
- Given the current slide is scored and in `results`, when a participant connects, then they receive the same after
  their first `state`, whether or not standings are shown. A late joiner has total 0 for the slides before.
- `rank` equals the rank in the staff entries computed from the same data.
- A participant's event holds no nickname, no data of another player and no view.
- Negative: given the current slide is not scored, or is `open` or `closed`, when a participant connects or the slide
  changes, then no `standings` is sent to participants.

### AC-6: Removing and restoring a participant

- Given standings are shown, when a host removes or restores a participant, then within 1 second every connected
  host and display receives `standings` computed without or with that participant. The view and `seq` stay.
- Given the current slide is scored and in `results`, shown or not, when a host removes or restores a participant,
  then within 1 second every connected participant also receives their own `standings` again.
- A restored participant has the total from their stored answers again, and receives it when they connect.
- Negative: given a participant is removed, then they receive `removed` and no `standings`.
- Negative: given standings are hidden, when a participant is removed or restored, then staff receive no `standings`.
  On a slide that is not scored or not revealed, nobody does.
- Negative: given removing an already removed participant, then the ack is `{ "ok": true }` and no `standings` is sent.

### AC-7: Restart and older sessions

- Given standings are shown, when the server restarts and clients reconnect, then `state.standings` is the same view,
  and staff and participants receive the same totals, ranks and entries as before.
- Given a live or lobby session stored before this change (no `standings` in its state), when the new version starts,
  then the session is restored with `standings` `hidden` and takes commands.
- Given a new session, then its stored state has `standings` `hidden`.
- Negative: given a stored `standings` value that is not one of the three views, when the server starts, then that
  session is not restored, `live_restore_failed` is logged, and the other sessions are restored, as for any invalid
  stored state today.

### AC-8: Speed and failures

- Given 500 active participants with stored answers on 20 revealed scored slides, when a host sends `leaderboard`,
  then the host's socket receives `standings` within 1 second of sending the command.
- Given the same session, when the host reveals a scored slide, then standings are computed once for all
  participants, not once for each.
- Negative: given the standings query fails, when the host shows standings, reveals a slide, returns to a revealed
  slide, or removes or restores a participant, then the command still succeeds with the ack `{ "ok": true }`, its other
  events are sent as usual, `standings` is left out, and one error is logged. The same holds when a client connects: it
  stays connected and gets its `state`. Hiding and showing again, or reconnecting, sends `standings` once the query
  works.
- Negative: given the state cannot be written, when the host sends `showStandings`, then there is no ack, and nothing
  is changed or sent, as for other commands today.

### Authorization, validation and logging (all AC)

- Only a host socket whose user still has the right to run the session may send `showStandings`. The checks and their
  order are the existing ones for `control`. A host who lost the right gets `forbidden` and is disconnected.
- `showStandings` counts toward the existing message limit (`rate_limited`).
- No log line contains a nickname, a total, a rank or an answer time.

## Contract Examples

Command, on the existing `control` event (strict object, exactly these keys):

```json
{ "cmd": "showStandings", "view": "leaderboard" }
```

Refused, when the view is not accepted now or the message is malformed:

```json
{ "ok": false, "error": "invalid_command" }
```

New fields in a host `state` (participants and displays get `standings` only):

```json
{ "standings": "leaderboard", "allowedStandings": ["leaderboard", "podium"] }
```

`standings` to hosts and displays, with the data of the AC-4 example:

```json
{
  "view": "podium",
  "entries": [
    { "rank": 1, "nickname": "Ada", "total": 1500 },
    { "rank": 2, "nickname": "Grace", "total": 1200 },
    { "rank": 2, "nickname": "Linus", "total": 1200 }
  ]
}
```

`standings` to Linus:

```json
{ "total": 1200, "rank": 2, "players": 4 }
```

## BDD Scenarios

```gherkin
Feature: Leaderboard and podium standings on the server

  Background:
    Given a live session with two scored slides followed by a slide without scores
    And a host, a display and the participants Ada, Linus, Grace and Ken are connected

  # AC-1
  Scenario: The host shows the leaderboard on a revealed scored slide
    Given the current slide is scored and in "results"
    When the host sends "showStandings" with view "leaderboard"
    Then the ack is ok
    And every role receives a "state" with standings "leaderboard" and "seq" one higher
    And the host and the display then receive "standings" with view "leaderboard"
    And no participant receives "standings"

  Scenario: The leaderboard holds exactly five entries when the sixth player ties with the fifth
    Given six active participants, and the fifth and sixth have the same total
    And the current slide is scored and in "results"
    When the host sends "showStandings" with view "leaderboard"
    Then "standings" holds exactly 5 entries

  Scenario: A display connects while the leaderboard is shown
    Given the leaderboard is shown
    When another display connects
    Then it receives "state" and then "standings" with view "leaderboard"

  Scenario: Showing standings leaves a blank big screen blank
    Given the current slide is scored and in "results" and blank is true
    When the host sends "showStandings" with view "leaderboard"
    Then the ack is ok
    And the new "state" has blank true and standings "leaderboard"

  Scenario Outline: The leaderboard is refused when there is nothing revealed to rank
    Given the session is <situation>
    When the host sends "showStandings" with view "leaderboard"
    Then the ack is "invalid_command"
    And nothing is stored or sent

    Examples:
      | situation                             |
      | in the lobby                          |
      | on a slide without scores             |
      | on a scored slide in phase "open"     |
      | on a scored slide in phase "closed"   |

  # AC-2
  Scenario: The host shows the podium on the last scored slide
    Given the second scored slide is current and in "results"
    And the first scored slide was never revealed
    When the host sends "showStandings" with view "podium"
    Then the ack is ok
    And the host and the display receive "standings" with view "podium" and the first 3 players

  Scenario: The host switches from the leaderboard to the podium
    Given the second scored slide is in "results" and the leaderboard is shown
    When the host sends "showStandings" with view "podium"
    Then exactly one "state" is sent, with standings "podium" and "seq" one higher

  Scenario Outline: The host state lists the accepted views
    Given the session is <situation>
    When a host connects
    Then allowedStandings in its "state" is <views>
    And the "state" of participants and displays has no allowedStandings

    Examples:
      | situation                                   | views                 |
      | in the lobby                                | []                    |
      | on a scored slide in phase "open"           | []                    |
      | on the revealed first scored slide          | [leaderboard]         |
      | on the revealed last scored slide           | [leaderboard, podium] |

  Scenario: The podium is refused while a scored slide is still to come
    Given the first scored slide is current and in "results"
    When the host sends "showStandings" with view "podium"
    Then the ack is "invalid_command"
    And nothing is stored or sent

  Scenario: A later slide whose type cannot be read counts as not scored
    Given a slide with an unreadable type follows the second scored slide
    And the second scored slide is current and in "results"
    When the host sends "showStandings" with view "podium"
    Then the ack is ok
    And allowedStandings is [leaderboard, podium]

  # AC-3
  Scenario: The host hides the standings
    Given the leaderboard is shown
    When the host sends "showStandings" with view "hidden"
    Then the ack is ok
    And every role receives a "state" with standings "hidden"
    And no "standings" is sent

  Scenario Outline: Moving to another slide hides the standings for good
    Given the leaderboard is shown on the second slide
    When the host sends "<command>"
    Then exactly one "state" is sent, with the new slide and standings "hidden"
    And returning to the second slide keeps standings "hidden"

    Examples:
      | command |
      | next    |
      | prev    |
      | goTo    |

  Scenario: Sending the view that is already set changes nothing
    Given the leaderboard is shown
    When the host sends "showStandings" with view "leaderboard"
    Then the ack is ok
    And nothing is stored or sent

  Scenario: Other host changes keep the view
    Given the leaderboard is shown
    When the host changes the banner, then blank, then the join lock
    Then each new "state" has standings "leaderboard"
    And no "standings" is sent

  Scenario: Hiding is refused in the lobby
    Given the session is in the lobby
    When the host sends "showStandings" with view "hidden"
    Then the ack is "invalid_command"

  Scenario Outline: A malformed command is refused
    Given the current slide is scored and in "results"
    When the host sends "showStandings" with <payload>
    Then the ack is "invalid_command"
    And nothing is stored or sent

    Examples:
      | payload                              |
      | no view                              |
      | view "table"                         |
      | view "leaderboard" and an extra key  |

  Scenario Outline: Other roles may not show standings
    Given the current slide is scored and in "results"
    When a <role> sends "showStandings" with view "leaderboard"
    Then the ack is "forbidden"
    And nothing is stored or sent

    Examples:
      | role        |
      | participant |
      | display     |

  # AC-4
  Scenario: Totals, shared ranks and order follow the example
    Given both scored slides are revealed with the answers of the AC-4 example
    When the host shows the leaderboard
    Then the entries are Ada 1500 rank 1, Grace 1200 rank 2, Linus 1200 rank 2 and Ken 0 rank 4, in that order

  Scenario: Equal totals and times are ordered by nickname key code units
    Given two participants with equal totals and times
    When the host shows the leaderboard
    Then they share a rank and are ordered by nickname key in ascending code unit order

  Scenario: An answered slide counts only once it is revealed
    Given Ada scored 900 on the first slide, and the host left it without a reveal
    And the second scored slide is in "results"
    When standings are computed
    Then Ada's total holds no points of the first slide
    When the host returns to the first slide and reveals it
    Then Ada's total holds its 900 points exactly once

  Scenario: A removed participant does not count
    Given Ada has the highest total and is removed
    When the host shows the leaderboard
    Then Ada has no entry and Grace and Linus have rank 1

  # AC-5
  Scenario: Every participant receives their own standing at the reveal
    Given the current slide is scored and Ken did not answer
    When the host reveals the results
    Then every participant receives "state" and then "standings" with only total, rank and players
    And Ken receives total 0
    And each rank equals the rank computed for the staff entries

  Scenario: A participant connects while standings are hidden
    Given the current slide is scored and in "results" and standings are hidden
    When Ada reconnects
    Then she receives "state" and then her own "standings"

  Scenario: No standing is sent before the reveal
    Given the current slide is scored and "open"
    When Ada reconnects
    Then she receives "state" and no "standings"

  # AC-6
  Scenario: Removing a participant updates the shown standings
    Given the leaderboard is shown
    When the host removes Ada
    Then within 1 second the host and the display receive "standings" without Ada
    And every other participant receives their own "standings" with players 3
    And "seq" and the view stay the same
    And Ada receives "removed" and no "standings"

  Scenario: A restored participant gets the stored total back
    Given Ada was removed with a total of 1500 and the leaderboard is shown
    When the host restores Ada and she connects
    Then the host and the display receive "standings" with Ada at 1500
    And Ada receives her own "standings" with total 1500

  Scenario: Removing a participant while standings are hidden sends staff nothing
    Given the current slide is scored and in "results" and standings are hidden
    When the host removes Ada
    Then no host or display receives "standings"
    And every other participant receives their own "standings"

  Scenario: Removing an already removed participant sends no standings
    Given Ada is removed and the leaderboard is shown
    When the host removes Ada again
    Then the ack is ok
    And no "standings" is sent

  # AC-7
  Scenario: Standings survive a restart
    Given the podium is shown
    When the server restarts and the clients reconnect
    Then every "state" has standings "podium"
    And staff and participants receive the same entries, totals and ranks as before

  Scenario Outline: A session stored before this change is restored
    Given a stored <status> session without standings in its state
    When the server starts
    Then the session is restored with standings "hidden"
    And it takes commands

    Examples:
      | status |
      | lobby  |
      | live   |

  Scenario: A stored view that does not exist stops only that session
    Given two stored sessions, one with standings "table"
    When the server starts
    Then that session is not restored and "live_restore_failed" is logged
    And the other session is restored

  # AC-8
  Scenario: The leaderboard is fast for a large session
    Given 500 active participants with stored answers on 20 revealed scored slides
    When the host sends "showStandings" with view "leaderboard"
    Then the host's socket receives "standings" within 1 second

  Scenario: A reveal computes the standings once
    Given 500 connected participants
    When the host reveals a scored slide
    Then the standings query runs exactly once

  Scenario Outline: A failing standings query does not fail the command
    Given the standings query fails
    When the host <action>
    Then the ack is ok
    And the other events are sent, without "standings"
    And exactly one error is logged

    Examples:
      | action                       |
      | shows the leaderboard        |
      | reveals a scored slide       |
      | returns to a revealed slide  |
      | removes a participant        |
      | restores a participant       |

  Scenario: Standings recover after a failing query
    Given the leaderboard was shown while the standings query failed
    And the query works again
    When the host hides and shows the leaderboard
    Then the host and the display receive "standings"

  Scenario: A client connects while the standings query fails
    Given the leaderboard is shown and the standings query fails
    When a display connects
    Then it stays connected and receives "state" without "standings"
    And exactly one error is logged

  Scenario: A state that cannot be written gives no ack
    Given the current slide is scored and in "results" and the state cannot be written
    When the host sends "showStandings" with view "leaderboard"
    Then no ack is sent
    And nothing is changed or sent

  # Authorization, validation and logging
  Scenario: A host who lost the right is refused and disconnected
    Given the host's user no longer has the right to run the session
    When the host sends "showStandings" with view "leaderboard"
    Then the ack is "forbidden"
    And the host is disconnected

  Scenario: The command counts toward the message limit
    Given the host has sent 20 accepted messages within one second
    When the host sends "showStandings" with view "leaderboard"
    Then the ack is "rate_limited"

  Scenario: Logs hold no standings data
    Given log output is recorded
    When the host shows standings, once with a working and once with a failing query
    Then no log line holds a nickname, a total, a rank or an answer time
```

## Test Awareness Matrix

| Category | Applicable? | What to test | Why | Watch out for |
| --- | --- | --- | --- | --- |
| Unit tests (backend) | Required | Ranking and order; allowed views; each `showStandings` transition; role views; shared schemas (command, state default, events); runtime sends, single computation and failures with a fake client | AC-1 to AC-8 | Test the lobby before the no-op rule: `hidden` is already set there, yet is `invalid_command`. Existing exact-state assertions (`session-service.test.ts`, `state-machine.test.ts`, `stored.test.ts`, `views.test.ts`) need the new field |
| Unit tests (frontend) | Required | No new behavior. The existing Vitest frontend tests stay green after the shared schemas change | AC-1, AC-2 (contract) | `useLiveSession` parses `state` with the strict shared schemas, so `hostFixtures.ts`, `liveFixtures.ts` and `bigScreenFixtures.ts` need the new fields |
| API integration tests | Required | Over real sockets in `*.spec.ts`: acks and events per role and their order; remove and restore; restart; older and invalid stored state; 500 participants on 20 slides | AC-1 to AC-8 | `session-start.spec.ts` asserts the full stored state. To prove that nothing was sent, wait for a later known event, not a fixed time |
| E2E / Playwright | Not Applicable | None here | No screen changes; #105 and #106 hold the journeys | The existing suite still runs in CI |
| Accessibility (WCAG 2.1 AA) | Not Applicable | None | No UI; #105 AC-7 and AC-8 | None |
| Translations / i18n | Not Applicable | None | The server sends no texts; #105 | None |
| Role-based / authorization | Required | Integration: participant and display get `forbidden`; a host who lost the right is refused and disconnected; `allowedStandings` only for hosts; a participant's event has exactly three keys | AC-2, AC-3, AC-5, Authorization | Assert exact keys, so an added field fails the test |
| Security (OWASP) | Required | Unit and integration: strict command schema, message limit, no standings data in logs, bound query parameters | AC-3, Authorization | Check the error path too: log through `safeError` |
| Performance | Required | Integration: `standings` within 1 second. Unit: one query for each reveal | AC-8 | Seed answers directly in the database, so the setup is not measured |

## Assumptions

- ASSUMPTION-1 (AC-1, "scored" is not defined): a slide is scored when its live definition accepts responses and has
  `score`. An unreadable type (`registry.live()` throws) is not scored.
- ASSUMPTION-2 (AC-2, format of `allowedStandings`): an array in the order `leaderboard`, `podium`; `[]` when neither is
  accepted, also in the lobby. It never lists `hidden`. This matches the table in #105 AC-4.
- ASSUMPTION-3 (AC-1, no players): with no active participant, the command works and `entries` is `[]`, which #105 AC-3
  displays.
- ASSUMPTION-4 (AC-5, order of events): `standings` comes after `state`. Its order relative to `feedback`, `results` and
  `counts` is not part of the contract.
- ASSUMPTION-5 (AC-6, "within 1 second"): the events after a removal or restore may be sent at once or throttled, as
  `participants` is today (250 ms). A delayed send uses the state at the time of sending, so it sends nothing to staff
  after a hide and nothing at all after a move to an unrevealed slide.
- ASSUMPTION-6 (AC-7, older state): a missing `standings` is read as `hidden` when the stored state is parsed. No
  database migration is needed.
- ASSUMPTION-7 (AC-8, "one error"): one log line for each command or connect with a failed query, with the session id
  and the safe error, following the existing `live_*_failed` events.
- ASSUMPTION-8 (API contract, state field): `state.standings` is in the view of every role, in the lobby too, where it
  is `hidden`.

## Codebase Notes

No approved criterion conflicts with the current code. Points that shape the implementation:

- `transition()` in `state-machine.ts` already gives the needed invalid, no-op and change results. `Slides.at()` may
  throw for an unreadable type, so the scan for the last scored slide must catch that for each slide.
- Revealed slides are the current one when `phase` is `results`, plus the entries of `slideStates` with that phase.
- `commit()` writes before it sends, and a throw leads to no ack in `message-handler.ts`, as AC-8 requires.
- SQLite sorts text by UTF-8 bytes, which differs from UTF-16 code unit order outside the basic plane. Do the
  `nickname_key` comparison in JavaScript with `<`, not with `ORDER BY` or `localeCompare`.
- `ResponseRepository` is the only code that reads the responses table, and it has no query over several slides yet.
- After a restart many participants reconnect at once, and each connect needs standings. Consider the cost of one full
  computation for each connect.

## Open Questions

None.

## Discovered Requirements

None. The screens (#105) and the journeys and docs (#106) already have their own stories.
