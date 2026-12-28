# Requirements: 105 - Show leaderboard and podium

- **Mode**: approved AC. The criteria below are copied verbatim from `context.md` and may not change.
- **Scope**: frontend (`apps/web`), plus E2E checks in `e2e/`. No server or shared contract changes.
- **Tracker verdict**: Not needed.

## Requirements

| ID | The system shall | Actor | Precondition | Priority | AC |
| --- | --- | --- | --- | --- | --- |
| REQ-LIVE-001 | show the leaderboard or podium on the big screen in place of the slide view | Host (command), audience (reads) | `state.standings` is not `hidden` | Must | AC-1, AC-2, AC-3 |
| REQ-LIVE-002 | offer the standings buttons that `state` allows on the presenter view and remote | Host of the session | Live slide | Must | AC-4, AC-5 |
| REQ-LIVE-003 | show and announce a participant's own total and rank on the phone | Participant | Slide in phase `results`, standing received | Must | AC-6, AC-7 |
| REQ-LIVE-004 | present all of this accessibly, translated and readable at the named sizes | All | Any of the above | Must | AC-8 |

All trace to tracker story 105.

## Contract in the merged code (#104)

From `packages/shared/src/live/` (`standings.ts`, `views.ts`, `socket.ts`) and `apps/server/src/live/session-runtime.ts`.

| Item | Schema or behavior |
| --- | --- |
| Command | `{ "cmd": "showStandings", "view": "hidden" \| "leaderboard" \| "podium" }` in `controlCommand` |
| `state.standings` | `standingsView`, in the state of every role |
| `state.allowedStandings` | Host state only: `[]`, `["leaderboard"]` or `["leaderboard", "podium"]` |
| `standings` to host and display | `staffStandingsEvent`: `{ view, entries: [{ rank, nickname, total }] }`, at most 5 entries |
| `standings` to a participant | `participantStandingsEvent`: `{ total, rank, players }`, `rank` and `players` at least 1 |

```json
{ "view": "leaderboard", "entries": [{ "rank": 1, "nickname": "Ada", "total": 1500 }] }
```

```json
{ "total": 1200, "rank": 2, "players": 4 }
```

- All objects are strict: an unknown key makes the event unreadable.
- The server sends `state` before the `standings` that belong to it, also on every (re)connect.
- Neither event carries a slide id. The web links an event to the slide of the last `state`.
- Showing a view sends `standings` to hosts and displays only. Participants get theirs at the reveal, on a return to a
  revealed slide, on connecting, and after a removal or restore (at most once per 250 ms).
- Any slide change sets `standings` to `hidden`. `setBlank` does not, and sends no new `standings`.
- The server sends at most 5 leaderboard entries and at most 3 podium entries.

## Acceptance Criteria

### AC-1: Leaderboard on the big screen

- Given `state.standings` is `leaderboard` and its entries have arrived, when the big screen renders, then the heading
  "Leaderboard" and the entries replace the slide view. The join area stays when the banner is on.
- Each entry shows rank, nickname and total, in the order received. The web does not sort, rank or cut the list.
- Given equal ranks, then both entries show the same rank number, for example 1, 2, 2, 4.
- Totals use the number format of the language, for example "1,500 points" and "1 point". A total of 0 shows "0 points".
- Negative: given `state.standings` is `hidden`, then the slide view shows, and the page holds no entry, also not as
  hidden text.

### AC-2: Podium on the big screen

- Given `state.standings` is `podium` and its entries have arrived, when the big screen renders, then AC-1 applies with
  the heading "Podium". First place stands out by size or height as well as by its rank number.
- Entries with the same rank get the same size and height.
- In the page's reading order, entries follow the order received, wherever they are placed visually.
- Negative: given fewer than 3 entries, then only those show, without empty places.

### AC-3: Blank, changes and missing entries

- Given `state.blank` is `true`, when standings are shown, then the big screen stays blank and the page holds no entry.
  When blank is turned off, the standings show.
- Given standings are shown, when a new `standings` event for the same view arrives (for example after a removal), then
  the list is replaced.
- Given standings are shown, when the slide changes or the view becomes `hidden`, then the slide view shows and the
  entries are dropped. They do not come back when standings are shown again.
- Given standings are shown, when the connection drops, then the last entries stay, with the existing "Reconnecting..."
  notice. After the reconnect, a `state` with the same slide and view keeps them until the next `standings` arrives; a
  `state` with another slide or view drops them.
- Negative: given entries that are missing or cannot be used, then the big screen shows:

  | Situation | Shown |
  | --- | --- |
  | No entries yet, or the event never comes | The view's heading and "Waiting for the standings..." |
  | Kept entries belong to the other view | The same; entries of one view never show under the other heading |
  | First event for this view is unreadable | The same |
  | Later event for this view is unreadable | The last readable entries |
  | `entries` is `[]` | The view's heading and "No participants to show." |

- The waiting text has no time limit. The host can hide and show the standings again to ask for them once more.

### AC-4: Host buttons

- Given a live slide, when the presenter view or remote renders, then it offers exactly these buttons:

  | `allowedStandings` | `standings` | Buttons |
  | --- | --- | --- |
  | `[]` | `hidden` | None |
  | `leaderboard` | `hidden` | "Show leaderboard" |
  | `leaderboard` | `leaderboard` | "Hide leaderboard" |
  | Both | `hidden` | "Show leaderboard", "Show podium" |
  | Both | `leaderboard` | "Show podium", "Hide leaderboard" |
  | Both | `podium` | "Show leaderboard", "Hide podium" |

- Given standings are shown, then the hide button is offered whatever `allowedStandings` holds.
- When the host activates a button, then `showStandings` is sent once, with `leaderboard`, `podium` or `hidden`.
- Given standings are shown, then the presenter view and remote also say "Showing the leaderboard" or "Showing the
  podium". They keep showing the current slide and do not list the entries.
- On the remote, the buttons come after the move buttons, which stay where they are.
- Negative: given the lobby, a slide without scores, or a scored slide that is `open` or `closed`, then none of these
  buttons is in the page. They are left out, not disabled.

### AC-5: Refused commands and focus

- The buttons follow `state` only. They change when the new `state` arrives, not when the button is activated.
- Given a standings button that has focus, when a new `state` removes it, whichever device caused that, then the focus
  goes to the hide button if standings are shown, to "Show leaderboard" if they are hidden and it is offered, and
  otherwise to "Next".
- Negative: given the command fails, then nothing is sent again by itself, the buttons and focus stay as they are until a
  new `state` arrives (after a `timeout` the command may have been applied), and the existing command alert shows:

  | Failure | Alert |
  | --- | --- |
  | `invalid_command` | "That is not possible now. The session may have changed on another device." |
  | `not_connected` | "Not connected, so nothing was sent." |
  | `timeout` | "No confirmation received. Check the current slide before you try again." |
  | `rate_limited` | "Too many commands. Wait a moment and try again." |
  | `forbidden` | "You can no longer control this session." |

- Negative: given focus is elsewhere, for example in "Go to slide", when the buttons change, then the focus does not move.

### AC-6: Total and rank on the phone

- Given the current slide is in phase `results`, when the phone receives a standing, then the result area shows the total
  and rank, for example "Total: 1,200 points" and "Rank 2 of 4". It shows also without an answer or feedback.
- The total and rank show at the reveal, whether or not the host shows standings. The phone looks the same while the
  leaderboard, podium or blank is on, and never lists other participants.
- Given a new standing arrives for the same slide, then it replaces the earlier one.
- Given the page is reloaded during `results`, or the host returns to the revealed slide, then the standing shows again
  when it arrives.
- Given the connection drops during `results`, then the last standing stays until a new one arrives or the slide changes.
- Negative: given no standing has arrived, or the first one is unreadable, then the phone shows #103's result without
  total and rank, and no error, zero or placeholder. An unreadable later one leaves the last readable standing.
- Negative: given the slide changes, then the standing of the earlier slide is gone at once. It never shows on another
  slide, in the lobby, or in phase `idle`, `open` or `closed`.

### AC-7: Announcements

- Given a slide is revealed, when the first standing for it arrives, then the phone announces total and rank politely
  once, for example "Total: 1,200 points. Rank 2 of 4", without moving the focus.
- Given the page is reloaded during `results`, or the host returns to the revealed slide, when the standing arrives, then
  it is announced once again, also when it is unchanged. A reconnect without a reload is not such a case.
- The standing's announcement does not remove #103's result from the live region before the slide or phase changes.
- Given a later standing with another rank or total, then the new total and rank are announced politely once.
- Negative: given a later standing in which only the number of players changed, or nothing did (for example after a
  reconnect), then the text is updated and nothing is announced.
- Negative: given the big screen, when standings appear or change, then nothing is announced, as for all its content.

### AC-8: Structure, texts, size and contrast

- Leaderboard and podium are lists with one item per entry. The rank is text in the item, for example "1", and is not told
  only by position, color, an icon or list numbering.
- Nicknames show as plain text, isolated for text direction (`bdi`). A nickname `<b>Ada</b>` shows those characters.
- All new texts come from the translations.
- Given 5 entries with nicknames of 24 wide characters without spaces and totals of 20,000, when the big screen shows
  either view at 1920 by 1080 with the join area, then no text of the standings is cut off or smaller than 32 px.
- Given a phone 320 px wide, when it shows the result with total and rank, or the remote with its standings buttons, then
  nothing scrolls sideways or is cut off, and every button is at least 44 by 44 px.
- Text has a contrast of at least 4.5:1, and shapes that carry meaning and focus indicators at least 3:1, in light and
  dark theme.
- Negative: given color is not visible, then rank, name and total of every entry can still be read.

### Authorization and validation (all AC)

- Access does not change. The server refuses `showStandings` from anyone but the session's host (#104). The phone and
  display link have no standings buttons.
- `standings` payloads are parsed with the shared schema of the role before use.

## BDD Scenarios

"Big screen" means both the host's window (`/w/:workspaceId/s/:sessionId/screen`) and the display link.

### Big screen

```gherkin
Feature: Standings on the big screen

  # AC-1
  Scenario Outline: A shown view replaces the slide view
    Given a revealed scored slide on the big screen with the join banner <banner>
    When a state with standings "<view>" and then its entries arrive
    Then the heading "<heading>" and the entries show
    And the slide view is not in the page
    And the join area is <joinArea>

    Examples:
      | view        | heading     | banner | joinArea |
      | leaderboard | Leaderboard | on     | shown    |
      | leaderboard | Leaderboard | off    | absent   |
      | podium      | Podium      | on     | shown    |

  Scenario: Entries keep the received order, ranks and number
    Given the leaderboard is shown
    When 5 entries arrive that are not sorted by total or rank
    Then 5 entries show in the received order, each with the received rank, nickname and total

  Scenario: Equal ranks show the same number
    Given the leaderboard is shown
    When entries with ranks 1, 2, 2 and 4 arrive
    Then the entries show the ranks 1, 2, 2 and 4

  Scenario Outline: Totals use the number format and plural of the language
    Given the leaderboard is shown
    When an entry with total <total> arrives
    Then the entry shows "<text>"

    Examples:
      | total | text         |
      | 1500  | 1,500 points |
      | 1     | 1 point      |
      | 0     | 0 points     |

  Scenario: Hidden standings leave nothing in the page
    Given entries were shown on the big screen
    When a state with standings "hidden" arrives
    Then the slide view shows
    And no nickname or total of an entry is anywhere in the page's markup

  # AC-2
  Scenario: First place stands out on the podium
    Given the podium is shown
    When entries with ranks 1, 2 and 3 arrive
    Then the first place is larger or higher than the second and third
    And every place shows its rank number

  Scenario: Equal ranks look equal on the podium
    Given the podium is shown
    When entries with ranks 1, 1 and 3 arrive
    Then both entries with rank 1 have the same size and height

  Scenario: The podium's reading order is the received order
    Given the podium is shown
    When entries for Ada, Grace and Linus arrive in that order
    Then the list items in the page are Ada, Grace and Linus in that order

  Scenario Outline: A podium with fewer than three entries has no empty places
    Given the podium is shown
    When <count> entries arrive
    Then the list has exactly <count> items

    Examples:
      | count |
      | 1     |
      | 2     |

  # AC-3
  Scenario: Blank wins over standings
    Given entries are shown
    When a state with blank true arrives
    Then the big screen is blank and the page holds no entry
    When a state with blank false and the same slide and view arrives
    Then the same entries show without a new standings event

  Scenario: Entries that arrive while blank show afterwards
    Given the leaderboard is on and the big screen is blank
    When new entries arrive and then a state with blank false
    Then the new entries show

  Scenario: A new event for the same view replaces the list
    Given the leaderboard shows Ada and Grace
    When an event for the leaderboard with only Ada arrives
    Then only Ada shows

  Scenario Outline: Dropped entries do not come back
    Given the leaderboard shows entries
    When <change>
    Then the slide view shows
    When a state shows the leaderboard again and no event has arrived
    Then "Waiting for the standings..." shows and no earlier entry is in the page

    Examples:
      | change                               |
      | a state with another slide arrives   |
      | a state with standings hidden arrives |

  Scenario: Entries stay during a lost connection
    Given the leaderboard shows entries
    When the connection drops
    Then the entries stay and "Reconnecting..." shows
    When a state with the same slide and view arrives after the reconnect
    Then the entries still show
    When the next standings event arrives
    Then its entries replace them

  Scenario Outline: A reconnect to something else drops the entries
    Given the leaderboard shows entries and the connection dropped
    When the first state after the reconnect has <difference>
    Then none of the earlier entries is in the page

    Examples:
      | difference                          |
      | another slide                       |
      | the podium on the same slide        |
      | standings hidden on the same slide  |

  Scenario Outline: Missing or unusable entries
    Given the big screen follows a revealed scored slide
    When <situation>
    Then the heading "<heading>" and <shown> show

    Examples:
      | situation                                                      | heading     | shown                          |
      | the leaderboard is shown and no event has come                 | Leaderboard | "Waiting for the standings..." |
      | the view changes from leaderboard to podium without an event   | Podium      | "Waiting for the standings..." |
      | the first event for the podium is unreadable                   | Podium      | "Waiting for the standings..." |
      | a readable leaderboard event is followed by an unreadable one  | Leaderboard | the last readable entries      |
      | a leaderboard event with an empty list arrives                 | Leaderboard | "No participants to show."     |

  Scenario: Waiting has no time limit and the host can ask again
    Given the big screen shows "Waiting for the standings..."
    When 10 minutes pass
    Then the same text still shows
    When the host hides and shows the leaderboard and its entries arrive
    Then the entries show

  # AC-7, big screen
  Scenario: The big screen announces no standings
    Given the big screen is open
    When standings appear, change and disappear
    Then no live region of the page holds or receives their text

  # AC-8, big screen
  Scenario Outline: Standings are a list with the rank as text
    Given the <view> is shown
    When its entries arrive
    Then the page has one list with one item per entry
    And each item holds the rank, nickname and total as text

    Examples:
      | view        |
      | leaderboard |
      | podium      |

  Scenario: A nickname is plain text
    Given the leaderboard is shown
    When an entry with the nickname "<b>Ada</b>" arrives
    Then the entry shows the characters "<b>Ada</b>" inside a bdi element
    And the entry holds no b element

  Scenario Outline: The widest entries fit at 1920 by 1080
    Given a real big screen of 1920 by 1080 with the join area in the <theme> theme
    When the <view> shows 5 entries with 24 wide characters and totals of 20,000
    Then no text of the standings is cut off or smaller than 32 px
    And text contrast is at least 4.5:1 and meaningful shapes at least 3:1

    Examples:
      | view        | theme |
      | leaderboard | light |
      | leaderboard | dark  |
      | podium      | light |
      | podium      | dark  |
```

### Host controls

```gherkin
Feature: Standings controls for the host

  # AC-4
  Scenario Outline: The buttons follow the state
    Given a live slide on the presenter view and on the remote
    When a state with allowedStandings <allowed> and standings "<standings>" arrives
    Then exactly these standings buttons are in the page: <buttons>

    Examples:
      | allowed             | standings   | buttons                         |
      | none                | hidden      | none                            |
      | leaderboard         | hidden      | Show leaderboard                |
      | leaderboard         | leaderboard | Hide leaderboard                |
      | leaderboard, podium | hidden      | Show leaderboard, Show podium   |
      | leaderboard, podium | leaderboard | Show podium, Hide leaderboard   |
      | leaderboard, podium | podium      | Show leaderboard, Hide podium   |

  Scenario Outline: Shown standings can always be hidden
    Given a live slide on the presenter view and on the remote
    When a state with no allowedStandings and standings "<standings>" arrives
    Then the button "<button>" is offered

    Examples:
      | standings   | button           |
      | leaderboard | Hide leaderboard |
      | podium      | Hide podium      |

  Scenario Outline: A button sends its command once
    Given the button "<button>" is offered
    When the host activates it
    Then exactly one control command showStandings with view "<view>" is sent

    Examples:
      | button           | view        |
      | Show leaderboard | leaderboard |
      | Show podium      | podium      |
      | Hide leaderboard | hidden      |
      | Hide podium      | hidden      |

  Scenario Outline: The host sees what the room sees, without the entries
    Given the presenter view and the remote show a revealed slide
    When a state with standings "<view>" and then its entries arrive
    Then both say "<text>" and still show the current slide
    And no entry is in either page

    Examples:
      | view        | text                    |
      | leaderboard | Showing the leaderboard |
      | podium      | Showing the podium      |

  Scenario: The remote keeps its move buttons in place
    Given the remote shows "Next" and "Previous"
    When the standings buttons appear
    Then "Next" and "Previous" have not moved
    And the standings buttons come after them in the page and in the tab order

  Scenario Outline: No standings buttons where there is nothing to show
    Given the session is <situation>
    When the presenter view or remote renders
    Then no standings button is in the page, also not disabled

    Examples:
      | situation                  |
      | in the lobby               |
      | on a slide without scores  |
      | on an open scored slide    |
      | on a closed scored slide   |

  # AC-5
  Scenario: The buttons wait for the state
    Given "Show leaderboard" is offered
    When the host activates it and the command is accepted, but no new state has arrived
    Then "Show leaderboard" is still offered
    When the state with standings "leaderboard" arrives
    Then "Hide leaderboard" is offered instead

  Scenario Outline: Focus follows a removed button
    Given both views are allowed and the button "<focused>" has the focus
    When a state caused by <device> has standings "<standings>" and allowedStandings <allowed>
    Then the focus is on "<target>"

    Examples:
      | focused          | device         | standings   | allowed             | target           |
      | Show leaderboard | this device    | leaderboard | leaderboard, podium | Hide leaderboard |
      | Show podium      | another device | podium      | leaderboard, podium | Hide podium      |
      | Hide podium      | another device | leaderboard | leaderboard, podium | Hide leaderboard |
      | Hide leaderboard | this device    | hidden      | leaderboard, podium | Show leaderboard |
      | Hide leaderboard | another device | hidden      | none                | Next             |
      | Show podium      | another device | hidden      | none                | Next             |

  Scenario: Focus elsewhere stays
    Given the focus is in "Go to slide"
    When a state changes the standings buttons
    Then the focus is still in "Go to slide"

  Scenario: A focused button that remains keeps the focus
    Given "Show podium" has the focus and standings are hidden
    When a state with standings "leaderboard" arrives
    Then "Show podium" still has the focus

  Scenario Outline: A failed command changes nothing by itself
    Given the focused button "Show leaderboard"
    When the host activates it and the command fails with "<failure>"
    Then the alert "<alert>" shows
    And no further command is sent, and the buttons and focus are unchanged

    Examples:
      | failure         | alert                                                                    |
      | invalid_command | That is not possible now. The session may have changed on another device. |
      | not_connected   | Not connected, so nothing was sent.                                      |
      | timeout         | No confirmation received. Check the current slide before you try again.  |
      | rate_limited    | Too many commands. Wait a moment and try again.                          |
      | forbidden       | You can no longer control this session.                                  |

  Scenario: A command that timed out may still have been applied
    Given "Show leaderboard" failed with a timeout
    When a state with standings "leaderboard" arrives
    Then "Hide leaderboard" is offered

  # AC-8, remote
  Scenario: The remote fits a phone
    Given a real remote 320 px wide in the light and in the dark theme
    When both standings buttons or a hide button show
    Then nothing scrolls sideways or is cut off
    And every button is at least 44 by 44 px, with a focus indicator of at least 3:1
    And the page has no axe violation

  Scenario: Standings are controlled with only the keyboard
    Given a real presenter view on a revealed scored slide
    When the host reaches "Show leaderboard" with Tab and presses Enter
    Then the big screen shows the leaderboard and the focus is on "Hide leaderboard"
    When the host presses Enter again
    Then the big screen shows the slide and the focus is on "Show leaderboard"
```

### Phone

```gherkin
Feature: Total and rank on the phone

  # AC-6
  Scenario Outline: The standing shows at the reveal
    Given a participant on a scored slide in phase results, <own result>
    When the standing with total 1200, rank 2 and 4 players arrives
    Then the result area shows "Total: 1,200 points" and "Rank 2 of 4"

    Examples:
      | own result                     |
      | with an answer and feedback    |
      | with an answer but no feedback |
      | without an answer              |

  Scenario Outline: The phone does not follow the big screen
    Given the phone shows its total and rank
    When a state with <change> arrives
    Then the phone looks the same and lists no other participant

    Examples:
      | change                  |
      | standings "leaderboard" |
      | standings "podium"      |
      | blank true              |

  Scenario: A newer standing replaces the earlier one
    Given the phone shows "Rank 2 of 4"
    When a standing with rank 1 and 3 players arrives for the same slide
    Then the phone shows "Rank 1 of 3" and no longer "Rank 2 of 4"

  Scenario Outline: The standing comes back
    Given the phone showed its total and rank
    When <event> and the standing arrives
    Then the total and rank show again

    Examples:
      | event                                             |
      | the page is reloaded during results               |
      | the host leaves and returns to the revealed slide |

  Scenario: The standing stays during a lost connection
    Given the phone shows its total and rank
    When the connection drops and returns with a state of the same slide
    Then the last standing stays until a new one arrives

  Scenario Outline: No usable standing
    Given the phone shows its quiz result
    When <situation>
    Then the quiz result shows without total, rank, error, zero or placeholder

    Examples:
      | situation                        |
      | no standing arrives              |
      | the first standing is unreadable |

  Scenario: An unreadable later standing changes nothing
    Given the phone shows "Rank 2 of 4"
    When an unreadable standing arrives
    Then the phone still shows "Rank 2 of 4"

  Scenario Outline: The standing belongs to its slide
    Given the phone shows its total and rank
    When a state with another slide in phase <phase> arrives
    Then the total and rank are gone at once

    Examples:
      | phase   |
      | idle    |
      | open    |
      | closed  |
      | results |

  Scenario Outline: A standing outside the results is not shown
    Given the phone is <situation>
    When a standing arrives
    Then no total or rank shows

    Examples:
      | situation         |
      | in the lobby      |
      | on an idle slide  |
      | on an open slide  |
      | on a closed slide |

  # AC-7
  Scenario: The first standing is announced once
    Given a control on the phone has the focus and the slide is revealed
    When the first standing for it arrives
    Then a polite live region receives "Total: 1,200 points. Rank 2 of 4" once
    And the focus has not moved

  Scenario Outline: A return announces the same standing again
    Given "Total: 1,200 points. Rank 2 of 4" was announced
    When <event> and the same standing arrives
    Then it is announced once more

    Examples:
      | event                                             |
      | the page is reloaded during results               |
      | the host leaves and returns to the revealed slide |

  Scenario: The quiz result stays in its live region
    Given the live region of the quiz result holds "Correct" and the points
    When the standing arrives and is announced
    Then that live region still holds "Correct" and the points

  Scenario Outline: A changed total or rank is announced once
    Given total 1200 and rank 2 of 4 were announced
    When a standing with total <total> and rank <rank> of 4 arrives
    Then "<text>" is announced politely once

    Examples:
      | total | rank | text                              |
      | 1200  | 1    | Total: 1,200 points. Rank 1 of 4  |
      | 900   | 2    | Total: 900 points. Rank 2 of 4    |

  Scenario Outline: An unimportant change is not announced
    Given total 1200 and rank 2 of 4 were announced
    When <event>
    Then the phone shows "Rank 2 of <players>"
    And no live region receives a new text about the standing

    Examples:
      | event                                               | players |
      | a standing with only 3 players instead of 4 arrives | 3       |
      | the same standing arrives after a reconnect         | 4       |

  # AC-8, phone
  Scenario: The result with total and rank fits a phone
    Given a real phone 320 px wide in the light and in the dark theme
    When the result with total and rank shows
    Then nothing scrolls sideways or is cut off and every button is at least 44 by 44 px
    And the page has no axe violation

  # Authorization
  Scenario Outline: Only the host has the buttons
    Given a revealed scored slide with standings allowed
    When the <page> renders
    Then it has no standings button

    Examples:
      | page                        |
      | phone                       |
      | big screen of a display link |
```

### Texts and validation

```gherkin
Feature: Standings texts and payloads

  # AC-8
  Scenario: Every new text is translated
    Given the pseudo translation is active
    When the big screen, presenter view, remote and phone show their standings states
    Then every text except nicknames, bare ranks and slide content is wrapped by the translation

  Scenario: Entries can be read without color
    Given the leaderboard or podium shows entries
    When color is not visible
    Then rank, nickname and total of every entry can still be read as text

  # Validation
  Scenario Outline: A payload of the wrong shape is not used
    Given the <role> page is waiting for its first standings event
    When an event with <payload> arrives
    Then the page behaves as if no event had come, and does not fail

    Examples:
      | role        | payload                            |
      | big screen  | the shape meant for a participant  |
      | big screen  | an unknown extra key in an entry   |
      | participant | the shape meant for the big screen |
      | participant | a rank of 0                        |
```

## Test Awareness Matrix

| Category | Applicable? | What to test, and why |
| --- | --- | --- |
| Unit tests (backend) | Not applicable | No server change; covered by #104 |
| Unit tests (frontend) | Required | Vitest with mocked socket and fetch: every scenario except those that say "real" (AC-1 to AC-8) |
| API integration tests | Not applicable | No route or socket change; #104 covers `showStandings` and `standings` |
| E2E / Playwright | Required | Layout, contrast, keyboard and one connected smoke flow (AC-8, AC-4, AC-5); see the split below |
| Accessibility (WCAG 2.1 AA) | Required | Unit: list semantics, live regions, focus. E2E: axe in both themes, keyboard, contrast, 44 px targets (AC-5, AC-7, AC-8) |
| Translations / i18n | Required | Unit: `apps/web/src/i18n/pseudo.test.tsx` gains the new states; plural and number format (AC-1, AC-8) |
| Role-based / authorization | Required | Unit: no standings buttons on the phone or display link. Server refusals are covered by #104 |
| Security (OWASP) | Required | Unit: markup in a nickname stays text; payloads are parsed; entries leave the markup when hidden or blank (AC-1, AC-3, AC-8) |
| Performance | Not applicable | At most 5 entries and one small event per change; load is #106 |

### E2E split between this story and #106

E2E is **Required here**, but only for what a unit test cannot measure. #106 AC-4 names the #105 AC-8 checks as already
existing and only adds what is missing.

| In #105 | In #106 |
| --- | --- |
| Both views with 5 widest entries at 1920 by 1080 with the join area: uncut, at least 32 px, axe and contrast in both themes | Whole quiz from authoring to podium, with three phones |
| Phone result with total and rank at 320 px: fit and axe in both themes | Totals add up over two questions and equal the big screen |
| Remote with standings buttons at 320 px: fit, 44 px targets, axe in both themes | Whole quiz from the remote |
| Presenter view: show and hide by keyboard only, focus on the next button, big screen follows | Reload, lost connection and server restart |

### Watch out for

- **Live regions**: `.quiz-result` in `QuizSlideViews.tsx` is a `role="status"`. A total and rank placed inside it would
  be announced when only the number of players changes. The visible text belongs beside it, and the announcement in an
  always mounted region of its own. The `announcer` region of `LivePage` is rewritten on phase and connection changes.
- **Existing tests**: `e2e/quiz-live.spec.ts` checks the exact texts of `.quiz-result p`, on slides that now also show a
  standing. Extra paragraphs inside that element break it.
- **Refused or pending answers**: `.quiz-result` is empty while `sending` or `answerRefused`; the standing shows anyway.
- **Order**: reset kept standings while handling `state`, by comparing slide and view with the previous `state`, also over a
  reconnect. A `state` for blank, banner or lock must keep them.
- **Focus**: a React element reused for another button would keep the focus on a button with a new meaning. "Next" can be
  `aria-disabled` on the last slide and still takes the focus. `useFocusAfterStart` already owns a ref to it.
- **Big screen**: `.bigscreen__view` hides its overflow, so a missing scroll bar proves nothing. Use `expectUncut`,
  `expectTextSizes` and `expectBigScreenState` from `e2e/support/bigscreen.ts`.
- **E2E data**: `tapLiveSocket(page).emit('standings', payload)` in `e2e/support/live.ts` delivers 5 entries with totals of
  20,000 for either view without playing 20 questions. It cannot be combined with `watchCommandAcks` on one page.
- **List semantics**: existing lists without markers carry `role="list"`, which Safari needs.

## UI Decision Matrix

| Data | Value | Shown |
| --- | --- | --- |
| Entries (big screen) | None usable yet | Heading and "Waiting for the standings..." |
| Entries (big screen) | `[]` | Heading and "No participants to show." |
| Entries (big screen) | 1 to 5 items | The list |
| Entries (presenter view, remote) | Any | Not listed |
| Total | 0 | "0 points" |
| Standing (phone) | None usable yet | Nothing |
| Standing (phone) | Readable, phase `results` | "Total: ..." and "Rank ... of ..." |

## Assumptions

- **ASSUMPTION-1** (AC-8, "5 entries ... either view"): the server sends at most 3 podium entries, but the shared schema
  accepts 5 and the criterion names 5. The podium therefore has to fit 5 entries too, and the E2E check delivers that
  payload itself.
- **ASSUMPTION-2** (AC-3, no slide id in the event): a `standings` event for hosts and displays whose `view` is not the
  shown one is ignored and does not replace usable entries.
- **ASSUMPTION-3** (AC-6, no slide id in the event): a standing belongs to the slide of the last readable `state`. One that
  arrives outside phase `results`, or after a `state` that could not be read, is ignored.
- **ASSUMPTION-4** (AC-1, heading level): "Leaderboard" and "Podium" are `h2` headings. The visually hidden `h1` with the
  session title stays, as on every slide.
- **ASSUMPTION-5** (AC-6, "the result area"): total and rank stand directly beside #103's verdict and points, as text
  that is not itself in a live region.
- **ASSUMPTION-6** (AC-4, "Showing the leaderboard"): this is plain text like "The big screen is blank" and is not
  announced; the focus change of AC-5 already tells a keyboard user. No keyboard shortcut is added.
- **ASSUMPTION-7** (AC-4, placement on the presenter view): the buttons stand with the other slide controls. Only the remote
  has a prescribed place.
- **ASSUMPTION-8** (AC-5, other failures): an unreadable ack shows the existing generic command alert, and
  `session_ended` ends the page, as for every other command.
- **ASSUMPTION-9** (AC-1, number format): English is the only language today, so "1,500" is checked in English and the
  format comes from the i18n number formatting, as in `live.quiz.points`.

## Open Questions

None. No approved criterion conflicts with the merged code of #103 and #104.

## Discovered Requirements

None.
