# Requirements: 107 - Author a poll slide

- **Story**: [107](https://github.com/sthirion/synapse/issues/107), scope full-stack
- **Mode**: approved AC (refinement marker of 2026-12-26). The criteria below are copied verbatim from `context.md`.
- **Tracker verdict**: Not needed
- **Predecessors**: #100, #101 and #102 are closed. **Out of scope**: voting, result bars and the big-screen fit of 8 long
  options (#108); poll journeys and docs (#109).

## Requirements

All requirements have priority Must and trace to story 107.

| ID | The system shall | Actor | Precondition | AC |
| --- | --- | --- | --- | --- |
| REQ-POLL-001 | add a `poll` slide with its defaults from the "Add slide" menu and the API | Member with `content.edit` | Presentation has fewer than 100 slides | AC-1 |
| REQ-POLL-002 | store only configs within the contract | Member with `content.edit` | Poll slide exists | AC-2 |
| REQ-POLL-003 | offer a panel to edit question, options and the two settings | Member with `content.edit` | Window at least 768 px wide | AC-3 |
| REQ-POLL-004 | report readiness with stable issue codes, and refuse to present a slide that is not ready | Host | Poll slide saved | AC-4 |
| REQ-POLL-005 | keep poll content on duplicate, copy and reorder | Member with `content.edit` | Ready poll slide | AC-5 |
| REQ-POLL-006 | show big screen and phone previews | Any member who can open the presentation | Poll slide exists | AC-6 |
| REQ-POLL-007 | build role configs, accept and replace votes, and aggregate them | Participant, display, host | Live session on a poll slide | AC-7 |
| REQ-POLL-008 | show question and options in every live view | Participant, display, host | Live session on a poll slide | AC-8 |
| REQ-POLL-009 | translate new texts, keep poll content out of logs, and leave other types unchanged | All | None | AC-9 |

## Contract

From the story's **Contract** section, which the criteria refer to.

### Config (`configVersion: 1`)

```json
{
  "title": "Where should we meet next year?",
  "options": [
    { "id": "8c1d2f6a-3b54-4f0e-8a77-1d2e3f4a5b01", "text": "By the sea" },
    { "id": "8c1d2f6a-3b54-4f0e-8a77-1d2e3f4a5b02", "text": "In the mountains" }
  ],
  "multiple": false,
  "hideResults": false
}
```

| Field | Enforced on every save (else `400 validation_failed`) | Missing |
| --- | --- | --- |
| `title` | Text, cleaned like content text, at most 200 code points | `""` |
| `options` | List of 0 to 8; ids distinct within the slide | `[]` |
| `options[].id` | UUID | Refused |
| `options[].text` | Text, cleaned like content text, at most 100 code points | Refused |
| `multiple` | Boolean | `false` |
| `hideResults` | Boolean | `false` |

Unknown keys are refused at both levels, so an option with `correct` is refused. `null` is refused everywhere.

### Readiness issues

| Condition | Path | Code | Message |
| --- | --- | --- | --- |
| Question blank | `title` | `question_required` | Enter a question. |
| Option text blank | `options.N.text` | `option_text_required` | Enter text for this option, or remove it. |
| Fewer than 2 options | `options` | `too_few_options` | Add at least 2 options. |

"Blank" means empty or only white space. `N` is the zero-based position.

### Live definition

| Member | Value |
| --- | --- |
| Response | Strict `{ optionIds }`: 1 to 8 distinct UUIDs |
| `acceptsResponses`, `allowAnswerChange`, `shareResultsWithAudience` | `true`, `true`, `true` |
| `acceptsResponse` | Every id is an option of the slide, and exactly one id when `multiple` is `false` |
| `timeLimitMs`, `score`, `feedback` | Not defined |
| `audienceConfig` | `{ title, multiple, options: [{ id, text }] }`, texts trimmed, in config order, the same in every phase |
| `displayConfig` | The same plus `hideResults` |
| Results | `{ answered, counts }`; `counts` has every option id, `0` included |

A vote, its possible acks, and the results after 3 votes:

```json
{ "slideId": "7b0c1c0e-3f0e-4b52-9a53-0d7a3a1f8a10", "payload": { "optionIds": ["8c1d2f6a-3b54-4f0e-8a77-1d2e3f4a5b01"] } }
```

```json
[{ "ok": true }, { "ok": false, "error": "invalid_response" }]
```

```json
{
  "answered": 3,
  "counts": {
    "8c1d2f6a-3b54-4f0e-8a77-1d2e3f4a5b01": 3,
    "8c1d2f6a-3b54-4f0e-8a77-1d2e3f4a5b02": 0
  }
}
```

## Acceptance Criteria

### AC-1: Add a poll slide

- Given the host, when they choose "Add slide" and then "Poll", then a slide of type `poll` is added after the selected
  one, with an empty question, two empty options with different ids, and "Allow several choices" and "Hide results until
  revealed" off. It is not ready.
- The menu lists "Content", "Quiz question" and "Poll", in that order.
- Given the web app opened on a plain `http` origin that is not localhost, when any page loads, then it starts without an
  error from the poll type.
- Negative: given a member without `content.edit`, when they add a poll slide through the API, then the answer is
  `403 forbidden`; a non-member gets `404 workspace_not_found`, a signed-out caller `401 unauthenticated`. Nothing is
  added.
- Negative: given 100 slides, when the host wants to add one, then "Add slide" is disabled, as today.

### AC-2: Only valid configs are stored

- Given a poll slide, when a config within the contract's limits is saved, then it is stored and returned with option
  order, ids and settings unchanged.
- Boundaries: a question of 200 and an option of 100 code points, 0 options and 8 options are accepted.
- Given a config without `title`, `options`, `multiple` or `hideResults`, when it is saved, then the missing field is
  stored as `""`, `[]`, `false` or `false`.
- Negative: given a config with one of these problems, when the host saves it through the API, then the answer is
  `400 validation_failed` with a detail at the path, and the stored slide and presentation version are unchanged:

  | Problem | Path |
  | --- | --- |
  | Question of 201 code points, or `null` | `config.title` |
  | 9 options, a repeated option id, or `options` is `null` | `config.options` |
  | Second option has an id that is not a UUID | `config.options.1.id` |
  | Second option has a text of 101 code points, `null` or missing | `config.options.1.text` |
  | `multiple` is `null` or a text | `config.multiple` |
  | `hideResults` is `null` or a text | `config.hideResults` |
  | Unknown key in the second option, for example `correct` | `config.options.1` |
  | Unknown key at the top level | `config` |

### AC-3: Edit the question, options and settings

- Given the panel, then it has a question field, one row per option (text, "Move up", "Move down", "Remove"), "Add option",
  and the checkboxes "Allow several choices" and "Hide results until revealed". It has no "Correct" checkbox and no time
  limit. Image and speaker notes work as on other slides.
- Given the host changes the question, an option text or a checkbox, or adds, removes or moves an option, when the status
  says "Saved" and the page is reloaded, then the panel shows the same question, options, order and settings.
- The option rows behave as in #102 AC-3 (accessible names with option numbers, focus, polite announcements, "Remove"
  disabled at 2 options), with a maximum of 8: at 8 options "Add option" is disabled and a hint gives the maximum.
- Given "Hide results until revealed", then a linked hint says "The big screen shows only the number of votes until you
  reveal the results."
- Everything above works with only the keyboard, without dragging, and at 768 px width.
- Negative: given a question or option over its limit, then "The question can be at most 200 characters." or "An option can
  be at most 100 characters." shows at that field and the config is held, as #101 defines.
- Negative: given an unsaved question or option text when saving stops, then it is listed as in #102 AC-3 ("Unsaved question
  of slide {n}", "Unsaved text of option {o} of slide {n}"). An unsaved checkbox is covered by the closing sentence of
  #101 AC-6.
- Negative: given a member without `content.edit` or a window under 768 px, then no panel is offered, as today.

### AC-4: Readiness

- Given a poll slide with a question that is not blank, 2 to 8 options and no blank option, when it is saved, then it is
  ready and has no issues, whatever the two settings are.
- Negative: given any condition of the **Readiness issues** table, when the slide is saved, then it is not ready and has
  exactly the listed issues, one per blank question or option and at most one at `options`. Each message shows once, at
  the question, at that option, or at the options group.
- Negative: given a presentation with a poll slide that is not ready, when a host presents it, then the session is refused
  with `409 presentation_not_ready` and the slide is listed as not ready, as for other slides.
- Two options with the same text do not make a slide not ready.

### AC-5: Copy, duplicate and reorder

- Given a ready poll slide, when the slide is duplicated, the presentation is duplicated or copied to another workspace, or
  slides are reordered, then question, option order, texts, ids, both settings, image, notes and readiness are the same as
  before.
- Given a duplicated slide, when the host edits the copy, then the original does not change.
- Negative: given a member without `content.edit`, when they duplicate or reorder, then the answer is `403 forbidden` and
  nothing changes.

### AC-6: Previews

- Given a poll slide, when any member who can open the presentation looks at the big screen or phone preview, then it shows
  the question, the options in order, and the image, as on content slides. Host edits show at once.
- The previews show no bars, counts or votes, and look the same for every value of the two settings.
- Display rules:

  | Value | Preview |
  | --- | --- |
  | Question blank | Left out |
  | Option text blank | A placeholder "Option {n}" |
  | Question and all options blank, no image | "Empty slide" |
  | Text over its limit | Shown in full; the preview scrolls, as today |

- Negative: given a question or option that contains markup, then it shows as plain text.

### AC-7: Live definition

- Given a live poll slide in phase `open`, `closed` or `results`, when role configs are built, then participants get exactly
  `{ title, multiple, options: [{ id, text }] }`, and displays get the same plus `hideResults`. The host gets the full
  config.
- Given an open poll slide, when a participant sends one known option id, or 1 to 8 distinct known ids when `multiple` is
  `true`, then the ack is `{ "ok": true }` and the vote is stored with no score.
- Given a stored vote, when the participant sends another valid one while the poll is open, then the ack is `{ "ok": true }`
  and only the new vote is stored and counted.
- Given votes, when results are built, then `answered` is the number of active participants who voted, and `counts` the
  number of them who chose each option. Without votes, `answered` and every count are `0`.
- Negative: given an unknown id, an id of another slide, or several ids when `multiple` is `false`, when it is sent, then the
  ack is `invalid_response`, nothing is counted, and an earlier vote stays.
- Negative: given no ids, 9 ids, a repeated id, a non-UUID or an extra key, when it is sent, then the ack is
  `invalid_response`, nothing is counted, and an earlier vote stays.
- Negative: given phase `open` or `closed`, then no message to a participant holds results or `hideResults`.
- Negative: given phase `closed` or `results`, when a participant sends a valid vote that differs from their stored one, or
  their first vote, then the ack is `answers_closed`, nothing is stored, and an earlier vote still counts. Sending the
  stored vote again gets `{ "ok": true }` and changes nothing.

### AC-8: Basic live views

- Given a live session on a poll slide, when a phone, the host's big screen, a display link or the presenter view shows it
  in phase `open`, `closed` or `results`, then the question and all options show in order, without a console error. The big
  screen also shows the image; the remote shows the question as its title.
- Option texts are a list and shown as plain text. No view offers a way to vote yet, and none shows bars or counts per
  option.
- No view shows a countdown, and the poll stays open until the host closes or reveals it.
- Given a phone 320 px wide and texts at their maximum length without spaces, then nothing scrolls sideways.
- On the big screen, long texts may be cut off at the bottom until #108, which owns the fit of 8 long options.
- The page around the view (phase text, answer count, announcements) works as for any answering type. Until #108, a phone
  therefore announces "Answers are open" while it offers no way to vote. This is the expected interim behavior.
- Negative: given a config with a missing question or options that are not a list, when a view renders, then it leaves out
  what is missing and does not crash.
- Negative: given a page loaded before this version, when a poll slide is shown, then it shows the existing "This page is
  out of date" message.

### AC-9: Texts and existing behavior

- All new texts come from the translations. Server English messages are never shown.
- Given a quiz slide, when it is edited or presented, then its rows keep the "Correct" checkbox, the maximum of 6 and the time
  limit, and its views are unchanged.
- Given a content slide, when it is edited or presented, then it behaves as before.
- Existing tests change only where they list the built-in types or use the server fixture type `poll`, which gets another
  name.
- Negative: given a server log line about a poll slide, then it has no question, option text or vote.

## BDD Scenarios

```gherkin
Feature: Author a poll slide

  # AC-1
  Scenario: The host adds a poll slide from the menu
    Given a host with a presentation whose first slide is selected
    When the host chooses "Add slide" and then "Poll"
    Then a slide of type "poll" is added directly after the first slide
    And it has an empty question, two empty options with different ids and both settings off
    And it is marked "Not ready"

  Scenario: The add menu lists the types in order
    Given a host in the editor
    When the host opens "Add slide"
    Then the menu lists "Content", "Quiz question" and "Poll" in that order

  Scenario: The app starts without crypto.randomUUID
    Given a browser page where crypto.randomUUID is not available
    When the host loads the app and adds a poll slide and a third option
    Then no page or console error occurs

  Scenario Outline: A caller without the right cannot add a poll slide
    Given a presentation in a workspace
    When <caller> adds a poll slide through the API
    Then the answer is <status> with code "<code>"
    And nothing is added

    Examples:
      | caller                          | status | code                |
      | a member without "content.edit" | 403    | forbidden           |
      | a non-member                    | 404    | workspace_not_found |
      | a signed-out caller             | 401    | unauthenticated     |

  Scenario: A full presentation takes no poll slide
    Given a presentation with 100 slides
    When the host opens it in the editor
    Then "Add slide" is disabled

  # AC-2
  Scenario Outline: A config within the limits is stored unchanged
    Given a poll slide
    When the host saves a config with <value>
    Then the stored and returned config equals the sent one

    Examples:
      | value                          |
      | a question of 200 code points  |
      | an option of 100 code points   |
      | 0 options                      |
      | 8 options                      |
      | both settings on               |

  Scenario Outline: A missing field gets its default
    Given a poll slide
    When the host saves a config without "<field>"
    Then "<field>" is stored as <default>

    Examples:
      | field       | default |
      | title       | ""      |
      | options     | []      |
      | multiple    | false   |
      | hideResults | false   |

  Scenario Outline: An invalid config is refused at its path
    Given a poll slide
    When the host saves a config with <problem> through the API
    Then the answer is 400 with code "validation_failed" and a detail at "<path>"
    And the stored slide and the presentation version are unchanged

    Examples:
      | problem                                 | path                  |
      | a question of 201 code points           | config.title          |
      | a null question                         | config.title          |
      | 9 options                               | config.options        |
      | a repeated option id                    | config.options        |
      | null options                            | config.options        |
      | a second option id that is not a UUID   | config.options.1.id   |
      | a second option of 101 code points      | config.options.1.text |
      | a null second option text               | config.options.1.text |
      | a missing second option text            | config.options.1.text |
      | multiple set to null                    | config.multiple       |
      | multiple set to a text                  | config.multiple       |
      | hideResults set to null                 | config.hideResults    |
      | hideResults set to a text               | config.hideResults    |
      | "correct" in the second option          | config.options.1      |
      | an unknown key at the top level         | config                |

  # AC-3
  Scenario: Edits made with only the keyboard survive a reload
    Given a host at 768 px width with a poll slide
    When the host types a question and options, adds, moves and removes options and turns both settings on with the keyboard
    And the status says "Saved" and the page is reloaded
    Then the panel shows the same question, options, order and settings

  Scenario: The panel has only poll controls
    Given a host with a poll slide
    When the panel shows
    Then it has "Allow several choices" and "Hide results until revealed"
    And the hint "The big screen shows only the number of votes until you reveal the results." describes the second one
    And it has no "Correct" checkbox and no time limit

  Scenario: The number of options is limited in the panel
    Given a poll slide with 7 options
    When the host adds one
    Then "Add option" is disabled and a hint gives the maximum of 8

  Scenario: Two options cannot be reduced further
    Given a poll slide with 2 options
    When the panel shows
    Then "Remove" is disabled in both rows

  Scenario Outline: A text over its limit is held
    Given a host with a poll slide
    When the host enters <text>
    Then "<message>" shows at that field
    And the config is not sent

    Examples:
      | text                         | message                                     |
      | a question of 201 characters | The question can be at most 200 characters. |
      | an option of 101 characters  | An option can be at most 100 characters.    |

  Scenario: Unsaved texts are listed when saving stops
    Given a host with an unsaved question and an unsaved second option on slide 1
    When saving stops
    Then "Unsaved question of slide 1" and "Unsaved text of option 2 of slide 1" are listed

  Scenario Outline: No panel is offered
    Given <situation>
    When the poll slide is opened
    Then no poll panel is offered

    Examples:
      | situation                       |
      | a member without "content.edit" |
      | a window 767 px wide            |

  # AC-4
  Scenario Outline: A complete poll is ready
    Given a poll slide with a question and <options>
    When it is saved with "multiple" <multiple> and "hideResults" <hide>
    Then it is ready and has no issues

    Examples:
      | options                        | multiple | hide  |
      | 2 filled options               | false    | false |
      | 8 filled options               | true     | true  |
      | 2 options with the same text   | true     | false |

  Scenario Outline: An incomplete poll is not ready
    Given an otherwise complete poll slide
    When it is saved with <condition>
    Then it is not ready and its only issue is "<code>" at "<path>"
    And the message shows once, at that place

    Examples:
      | condition                      | code                 | path           |
      | a question of only white space | question_required    | title          |
      | a blank second option          | option_text_required | options.1.text |
      | 1 option                       | too_few_options      | options        |
      | 0 options                      | too_few_options      | options        |

  Scenario: A poll that is not ready cannot be presented
    Given a presentation with a poll slide that is not ready
    When the host presents it
    Then the answer is 409 with code "presentation_not_ready"
    And the slide is listed as not ready

  # AC-5
  Scenario Outline: Poll content survives a copy or a move
    Given a ready poll slide with an image, notes and both settings on
    When <action>
    Then question, option order, texts, ids, settings, image, notes and readiness are the same

    Examples:
      | action                                              |
      | the slide is duplicated                             |
      | the presentation is duplicated                      |
      | the presentation is copied to another workspace     |
      | the slides are reordered                            |

  Scenario: Editing a duplicate leaves the original alone
    Given a duplicated poll slide
    When the host changes an option of the copy
    Then the original has its old text

  Scenario Outline: A member without the right cannot duplicate or reorder
    Given a member without "content.edit"
    When they <action>
    Then the answer is 403 with code "forbidden" and nothing changes

    Examples:
      | action                   |
      | duplicate the poll slide |
      | reorder the slides       |

  # AC-6
  Scenario Outline: The preview shows the poll without results
    Given a poll slide with a question, options and an image
    When a member opens the <variant> preview with any value of the two settings
    Then it shows the question, the options in order and the image
    And it shows no bars, counts or votes

    Examples:
      | variant    |
      | Big screen |
      | Phone      |

  Scenario: Blank values follow the display rules
    Given a poll slide with a blank question and a blank second option
    When a member looks at the preview
    Then the question is left out and the second option shows as "Option 2"

  Scenario: An empty poll shows as an empty slide
    Given a poll slide with a blank question, only blank options and no image
    When a member looks at the preview
    Then it shows "Empty slide"

  Scenario: Markup shows as plain text in the preview
    Given a poll slide with an option "<b>Red</b>"
    When a member looks at the preview
    Then the text "<b>Red</b>" shows literally

  # AC-7
  Scenario Outline: Each role gets its own config
    Given a live poll slide in phase "<phase>"
    When the role configs are built
    Then participants get exactly title, multiple and options with id and text
    And displays get the same plus hideResults
    And the host gets the full config

    Examples:
      | phase   |
      | open    |
      | closed  |
      | results |

  Scenario: A changed vote replaces the earlier one
    Given an open single-choice poll and a stored vote for option A
    When the participant votes for option B
    Then the ack is ok
    And answered is 1, A counts 0 and B counts 1
    And the stored vote has no score

  Scenario: Several choices are counted per option
    Given an open poll with "multiple" on and 8 options
    When one participant votes for all 8 options
    Then the ack is ok, answered is 1 and every option counts 1

  Scenario: Results without votes are zero
    Given an open poll without votes
    When the results are built
    Then answered and the count of every option are 0

  Scenario: A removed participant does not count
    Given two participants who voted
    When the host removes one of them
    Then answered and the counts hold only the other vote

  Scenario Outline: An invalid vote is refused
    Given an open single-choice poll and a stored vote for option A
    When the participant sends <vote>
    Then the ack is "invalid_response"
    And the vote for option A still counts

    Examples:
      | vote                       |
      | an unknown id              |
      | an id of another slide     |
      | two known ids              |
      | no ids                     |
      | 9 ids                      |
      | a repeated id              |
      | an id that is not a UUID   |
      | an extra key               |

  Scenario Outline: A vote after closing is refused
    Given a poll in phase "<phase>" and a participant with <stored>
    When the participant sends a valid vote for option B
    Then the ack is "answers_closed" and nothing is stored

    Examples:
      | phase   | stored                     |
      | closed  | a stored vote for option A |
      | closed  | no stored vote             |
      | results | a stored vote for option A |
      | results | no stored vote             |

  Scenario Outline: Repeating the stored vote after closing changes nothing
    Given a poll in phase "<phase>" and a stored vote for option A
    When the participant sends the same vote again
    Then the ack is ok and the results are unchanged

    Examples:
      | phase   |
      | closed  |
      | results |

  Scenario: Participants get no results before the reveal
    Given a poll with votes in phase "open"
    When the host closes it
    Then no message to a participant so far holds results or hideResults

  # AC-8
  Scenario Outline: Every live view shows the poll
    Given a live session on a poll slide with 8 options
    When <view> shows it in phases open, closed and results
    Then the question and all 8 options show in order as a list
    And there is no vote control, bar, count per option, countdown or console error

    Examples:
      | view                  |
      | a phone               |
      | the host's big screen |
      | a display link        |
      | the presenter view    |

  Scenario: The remote shows the question as its title
    Given a live session on a poll slide
    When the host opens the remote
    Then the question is its title

  Scenario: Long texts do not scroll sideways on a small phone
    Given a phone 320 px wide
    And a poll with a question of 200 and options of 100 characters without spaces
    When the poll shows
    Then the page has no horizontal overflow

  Scenario Outline: A damaged config does not crash a view
    Given a poll config with <damage>
    When a live view renders it
    Then what is missing is left out and nothing is thrown

    Examples:
      | damage                      |
      | a missing question          |
      | options that are not a list |

  Scenario: An older page asks for a reload
    Given a page whose registries do not know the type "poll"
    When a poll slide is shown
    Then it shows "This page is out of date. Reload it to continue."

  # AC-9
  Scenario: New texts are translated
    Given the pseudo-translation
    When the poll panel, previews and live views show
    Then every new fixed text is pseudo-translated

  Scenario: The quiz keeps its own limits
    Given a quiz slide with 6 options
    When the host edits it
    Then "Add option" is disabled, and the "Correct" checkboxes and the time limit are there

  Scenario: Logs hold no poll content
    Given a poll slide with marker texts
    When it is saved, refused, presented and voted on
    Then no server log line holds the question, an option text or a vote
```

## Test Awareness Matrix

| Category | Applicable? | What to test |
| --- | --- | --- |
| **Unit Tests (Backend)** | Required | Shared `poll` definition: schemas, defaults, readiness, role configs, `acceptsResponse`, aggregator |
| **Unit Tests (Frontend)** | Required | Editor panel, previews, live views, both registries |
| **API Integration Tests** | Required | Add, save, readiness, present, copy and reorder over HTTP; votes and role configs over the socket |
| **E2E / Playwright Tests** | Required | Keyboard authoring at 768 px with reload; basic live views in each window; 320 px phone |
| **Accessibility (WCAG 2.1 AA)** | Required | axe on editor and live views; names, linked hint, focus, announcements |
| **Translations / i18n** | Required | Pseudo-translation test of all new texts |
| **Role-Based / Authorization** | Required | 401, 403 and 404 on add; 403 on duplicate and reorder; no panel for viewers |
| **Security (OWASP)** | Required | Strict validation, markup as text, no early results or `hideResults` for participants, no poll content in logs |

### Unit Tests (Backend)

- **Why**: AC-1, AC-2, AC-4, AC-7.
- **Watch out for**: limits count code points, so use emoji at 200/201 and 100/101. A question of 1 option that is blank has
  two issues. Role configs must tolerate a damaged config, because the host's big screen runs `displayConfig` in the
  browser (`BigScreenSession.tsx`). `remove` of an unknown participant must not throw. Assert that `timeLimitMs`, `score`
  and `feedback` are absent.

### Unit Tests (Frontend)

- **Why**: AC-1, AC-3, AC-4, AC-6, AC-8, AC-9.
- **Watch out for**: the live quiz helpers stop at 6 options (`OPTION_LETTERS` and `SHAPES`, A to F), so reusing
  `letteredOptions` unchanged drops options 7 and 8. Test with 8. `OptionRows` already hides "Correct" without `markable`.

### API Integration Tests

- **Why**: AC-1, AC-2, AC-4, AC-5, AC-7, AC-9.
- **Watch out for**: follow `presentation-quiz.spec.ts` and `socket-quiz.spec.ts`. Compare the library snapshot and version
  after each refusal. Test votes with the real `poll` type, not the renamed fixture.

### E2E / Playwright Tests

- **Why**: AC-1, AC-3, AC-8.
- **Watch out for**: follow `e2e/quiz-authoring.spec.ts`. Keep to authoring and basic views; voting journeys are #108 and
  #109. Check console errors in every window, and overflow with texts without spaces.

### Accessibility

- **Why**: AC-3, AC-8. Levels: frontend unit tests for names, descriptions, focus and status texts; E2E for axe and
  keyboard-only use.
- **Watch out for**: the hint of "Hide results until revealed" must be its accessible description. Views without a question
  must not refer to a missing label id.

### Translations / i18n

- **Why**: AC-9. Level: frontend unit (`apps/web/src/i18n/pseudo.test.tsx`).
- **Watch out for**: user content is not translated; the placeholder "Option {n}" is.

### Role-Based / Authorization

- **Why**: AC-1, AC-3, AC-5. Levels: integration for the API, frontend unit for the missing panel.
- **Watch out for**: rights come from `can()`; no role strings and no new route.

### Security

- **Why**: AC-2, AC-6, AC-7, AC-8, AC-9. Levels: integration and frontend unit.
- **Watch out for**: check raw participant messages, not only the view. Use unique marker texts and option ids in log tests.

## Assumptions

- **ASSUMPTION-1** (AC-7, "differs from their stored one"): the engine compares payloads including the order of `optionIds`
  (`isDeepStrictEqual` in `session-responses.ts`). The same options in another order count as a different vote, so after
  closing they get `answers_closed`. The engine stays unchanged.
- **ASSUMPTION-2** (AC-9, fixture name): the fixture gets a name that describes its behavior, for example `shared`. It must be
  renamed in the same change that registers `poll`, because `createSlideRegistry` throws on a duplicate type.
- **ASSUMPTION-3** (AC-9, "list the built-in types"): this covers `content.test.ts` and `registry.test.ts` in shared,
  `registry.test.ts` in server and web, and the menu test in `EditorQuiz.test.tsx`.
- **ASSUMPTION-4** (AC-4, two issues at once): the "one per blank" rule and the `options` rule add up, so one blank option
  alone gives both `option_text_required` and `too_few_options`, as in the quiz.
- **ASSUMPTION-5** (AC-8, remote): the remote needs only the title. Without a `Remote` view the existing page shows it, cut
  after three lines.
- **ASSUMPTION-6** (AC-8, total number of votes): the poll views show no total of their own. The existing "Answers: {n}" of
  the presenter view and remote stays.
- **ASSUMPTION-7** (AC-3, limits): the poll gets its own limit constants, so the quiz maximum of 6 does not change.
- **ASSUMPTION-8** (AC-8, option labels): the story does not say whether live options carry a letter or shape. The
  implementer may choose; quiz views and their A to F labels stay unchanged.

## Discovered Requirements

None.

## Open Questions

None. The code read for this analysis contradicts no approved criterion.
