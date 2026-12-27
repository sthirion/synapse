# Requirements: #102 Author a quiz question slide

**Story**: [#102](https://github.com/sthirion/synapse/issues/102) | **Scope**: `[full-stack]` | **Effort**: L
**Mode**: approved AC, copied verbatim from `context.md`
**Depends on**: #100 (PR #123) and #101 (PR #124), both merged | **Consumed by**: #103, #107

As a host, I want to add quiz questions to a presentation, so that my audience can compete.

## Scope

In scope: the shared `quiz` type (config, response, live definition), its editor panel and previews, and basic live
views that show the question and options.

Out of scope:

- Answering from the phone, "Answer received", right or wrong, points, bars, correct marks on live views, letters and
  shapes, fitting long questions on the big screen (#103).
- Standings (#104, #105), the full quiz journeys and the load check (#106).

No new HTTP route, socket event, error code, database change or environment variable is needed.

## Open Questions

1. **Blocking**: AC-4 refers to a **Readiness issues** table that is not in the tracker story, `context.md` or
   `.github/memorybank/features/quiz-slides/`. The issue codes and message texts are therefore not in the approved text.
   The table was found in the local, uncommitted refinement of this story
   (`.github/scratch/refine/102/requirements.md`), whose AC are the ones that were sent to the tracker. #107 repeats three
   of its four rows and says "The codes and messages are those of #102". Options:
   - Use the table as found, copied under **Readiness issues** below (recommended). Nothing in the approved AC contradicts
     it, and this document is written on it.
   - Give other codes or messages. #107 must then change too.

## Codebase Findings

| Finding | Where | Effect |
| --- | --- | --- |
| Both web registries throw at startup when a shared type has no module | `apps/web/src/slides/registry.ts`, `liveRegistry.ts` | Type, editor and live views ship together |
| `createSlideRegistry` calls `defaultConfig()` when it is built, and the web builds one while the page loads | `packages/shared/src/slides/registry.ts`, `BigScreenSession.tsx` | `crypto.randomUUID` does not exist on plain `http` origins other than localhost, so using it there would stop every page (AC-1) |
| `title` rules must be a plain number, and an unsaved `config.title` is always labelled "Unsaved title of slide {n}" | `registry.ts` (web), `editorStore.ts` (`unsavedTexts`), `UnsavedTexts.tsx` | The quiz needs "Unsaved question of slide {n}" (AC-3). `registry.test.ts` asserts that a `title` rule with labels is rejected, and AC-11 does not allow changing that test: see ASSUMPTION-14 |
| "Unsaved text of option {o} of slide {n}" and its deleted variant exist | `en.ts` (`editor.unsaved.optionText`) | Reused |
| `SlideEditor` is keyed by slide id only, so it stays mounted when the host reloads after a conflict | `EditorPage.tsx` | A locally kept invalid time limit must be reset on reload explicitly (AC-3) |
| An issue is shown only at a declared field, and list issues wait while the local list differs from the saved one | `SlideEditor.tsx`, `fieldPaths.ts` | The quiz module declares `title`, `options`, `options.*.text` and `timeLimitSeconds` |
| Only one message is kept per config path | `placeIssues` in `SlideEditor.tsx` | At most one issue per path (AC-4) |
| The fixtures spread the shared types and add their own `quiz` | `apps/server/test/fixtures/slide-types.ts` | "Duplicate slide type: quiz" until it is renamed. Used in 7 server test files: `session-responses.test.ts`, `restart-recovery`, `socket-responses`, `socket-responses-registry`, `socket-results`, `socket-scoring` and `server-process` (`.spec.ts`) |
| Four assertions expect `content` to be the only type | `content.test.ts`, `registry.test.ts` (shared, server, web) | They are extended (AC-11) |
| Add, update, duplicate, copy and reorder work on any registered type; refused paths get the prefix `config.` | `presentation-service.ts` | No route or service change is expected |
| The engine already calls `acceptsResponse`, `score` and `feedback`, and refuses a score that is not an integer | `session-responses.ts` (#100) | Only the definition is needed; `score` must round |
| `results` go to hosts and displays while answers are open | `session-responses.ts` | Results never mark correct options (AC-7) |
| A host's big screen gets the full config and applies `displayConfig` itself | `BigScreenSession.tsx` | The live definition also runs in the browser |

## Contract

### Config (`configVersion: 1`)

```json
{
  "title": "Which planet is the largest?",
  "options": [
    { "id": "5b0f6d0e-0a57-4a0e-9d0a-0f4f3c1f7a01", "text": "Jupiter", "correct": true },
    { "id": "5b0f6d0e-0a57-4a0e-9d0a-0f4f3c1f7a02", "text": "Mars", "correct": false }
  ],
  "timeLimitSeconds": 20
}
```

| Field | Enforced on every save (else `400 validation_failed`) | Missing |
| --- | --- | --- |
| `title` | Text, cleaned like content text, at most 200 code points | `""` |
| `options` | List of 0 to 6; ids distinct within the slide | `[]` |
| `options[].id` | UUID | Refused |
| `options[].text` | Text, cleaned like content text, at most 100 code points | Refused |
| `options[].correct` | Boolean | Refused |
| `timeLimitSeconds` | Whole number, 5 to 120 | `20` |

Unknown keys are refused at both levels. `null` is refused everywhere.

### Readiness issues

Source: the local refinement of this story, not the tracker (open question 1).

| Condition | Path | Code | Message |
| --- | --- | --- | --- |
| Question blank | `title` | `question_required` | Enter a question. |
| Option text blank | `options.N.text` | `option_text_required` | Enter text for this option, or remove it. |
| Fewer than 2 options | `options` | `too_few_options` | Add at least 2 options. |
| At least 2 options, none correct | `options` | `correct_option_required` | Mark at least one option as correct. |

"Blank" means empty or only white space. `N` is the zero-based position.

### Live definition

| Member | Value |
| --- | --- |
| Response | Strict `{ optionIds }`: 1 to 6 distinct UUIDs |
| `acceptsResponses`, `allowAnswerChange`, `shareResultsWithAudience` | `true`, `false`, `false` |
| `timeLimitMs` | `timeLimitSeconds * 1000` |
| `acceptsResponse` | Every id is an option of the slide; exactly one id when only one option is correct |
| `audienceConfig`, `displayConfig` | `{ title, multiple, options: [{ id, text }] }`, texts trimmed, in config order; in phase `results` each option also has `correct` |
| `multiple` | `true` when more than one option is correct |
| Results | `{ answered, counts }`; `counts` has every option id, `0` included |
| `feedback` | `{ correct, points }` |

What a phone or display gets in phase `open`, and the results a host gets:

```json
[
  {
    "title": "Which planet is the largest?",
    "multiple": false,
    "options": [
      { "id": "5b0f6d0e-0a57-4a0e-9d0a-0f4f3c1f7a01", "text": "Jupiter" },
      { "id": "5b0f6d0e-0a57-4a0e-9d0a-0f4f3c1f7a02", "text": "Mars" }
    ]
  },
  {
    "answered": 3,
    "counts": {
      "5b0f6d0e-0a57-4a0e-9d0a-0f4f3c1f7a01": 3,
      "5b0f6d0e-0a57-4a0e-9d0a-0f4f3c1f7a02": 0
    }
  }
]
```

## Requirements

All are priority Must, tracker story #102. "The host" is a member with `content.edit`.

| ID | The system shall | Precondition | Actor | AC |
| --- | --- | --- | --- | --- |
| REQ-QUIZ-001 | add a quiz slide with defaults | Fewer than 100 slides | Host | AC-1 |
| REQ-QUIZ-002 | store only valid quiz configs | Quiz slide exists | Host | AC-2 |
| REQ-QUIZ-003 | let the host edit question, options, correct marks and time limit | Editor open, 768 px or wider | Host | AC-3 |
| REQ-QUIZ-004 | say whether a quiz slide is ready, and why not | Quiz slide saved | Host | AC-4 |
| REQ-QUIZ-005 | keep quiz content when copied, duplicated or reordered | Quiz slide exists | Host | AC-5 |
| REQ-QUIZ-006 | preview question and options | Editor open | Any member | AC-6 |
| REQ-QUIZ-007 | keep correct options from phones and displays before the reveal | Live session on a quiz slide | Participant, display | AC-7 |
| REQ-QUIZ-008 | refuse answers that do not fit the slide | Quiz slide open | Participant | AC-8 |
| REQ-QUIZ-009 | score answers by exact set and time | Quiz slide open | Participant | AC-9 |
| REQ-QUIZ-010 | show question and options on every live view | Live session on a quiz slide | All roles | AC-10 |
| REQ-QUIZ-011 | take new texts from the translations, keep existing behavior and keep quiz text out of the logs | None | All roles | AC-11 |

## Acceptance Criteria

### AC-1: Add a quiz slide

- Given the host, when they choose "Add slide" and then "Quiz question", then a slide of type `quiz` is added after the
  selected one, with an empty question, two empty options with different ids, none correct, and a 20 second limit. It is
  not ready.
- The menu lists "Content" first, then "Quiz question".
- Given the web app opened on a plain `http` origin that is not localhost, when any page loads, then it starts without an
  error from the quiz type.
- Negative: given a member without `content.edit`, when they add a quiz slide through the API, then the answer is
  `403 forbidden`; a non-member gets `404 workspace_not_found`, a signed-out caller `401 unauthenticated`. Nothing is
  added.
- Negative: given 100 slides, when the host wants to add one, then "Add slide" is disabled, as today.

### AC-2: Only valid configs are stored

- Given a quiz slide, when a config within the contract's limits is saved, then it is stored and returned with option
  order, ids and marks unchanged.
- Boundaries: a question of 200 and an option of 100 code points, 6 options, and limits of 5 and 120 are accepted.
- Given a config without `title`, `options` or `timeLimitSeconds`, when it is saved, then the missing field is stored as
  `""`, `[]` or `20`.
- Negative: given a config with one of these problems, when the host saves it through the API, then the answer is
  `400 validation_failed` with a detail at the path, and the stored slide and presentation version are unchanged:

  | Problem | Path |
  | --- | --- |
  | Question of 201 code points, or `null` | `config.title` |
  | 7 options, a repeated option id, or `options` is `null` | `config.options` |
  | Second option has an id that is not a UUID | `config.options.1.id` |
  | Second option has a text of 101 code points, `null` or missing | `config.options.1.text` |
  | Second option has a `correct` that is `null` or missing | `config.options.1.correct` |
  | Limit of 4, 121, 12.5 or `null` | `config.timeLimitSeconds` |
  | Unknown key in the second option | `config.options.1` |
  | Unknown key at the top level | `config` |

### AC-3: Edit the question, options and time limit

- Given the panel, then it has a question field, one row per option (text, "Correct" checkbox, "Move up", "Move down",
  "Remove"), "Add option", and a time limit field in seconds. Every control's accessible name includes its option number,
  starting at 1. Image and speaker notes work as on other slides.
- Given fewer than 6 options, when the host adds one, then an empty, not correct option with a new id is last and its
  text field has focus. At 6 options "Add option" is disabled and a hint gives the maximum.
- Given more than 2 options, when the host removes one, then the others keep id, text and mark, and focus goes to the text
  of the option now in that place, or of the last option. With 2 options "Remove" is disabled on both.
- Given the host moves an option up or down, then its id, text and mark move with it, and focus stays on the pressed
  button, or goes to the opposite one when the pressed one becomes disabled. "Move up" is disabled on the first option and
  "Move down" on the last.
- Adding, removing and moving are announced politely, for example "Option 2 moved to position 1 of 4."
- Given any number of options, when the host marks them, then zero, one, several or all can be correct.
- Everything above works with only the keyboard, without dragging, and at 768 px width.
- Given an option or question over its limit, then "The question can be at most 200 characters." or "An option can be at
  most 100 characters." shows at that field and the config is held, as #101 defines.
- Given a time limit that is a whole number from 5 to 120, when the host types it, then it is saved after the usual pause.
- Negative: given a time limit that is empty, not a whole number or outside 5 to 120, then it is never sent and the last
  valid limit stays in the config. When the field loses focus, it keeps what was typed and shows "Enter a whole number
  from 5 to 120. The limit is still {n} seconds.", linked to the field as an alert. The message goes when the value is
  valid. Other changes to the slide are still saved.
- Given such an invalid entry, when the host reloads after a conflict or failure, or selects another slide and returns,
  then the field shows the limit in the config.
- Given an unsaved question or option text when saving stops, then it is listed as #101 defines, labelled "Unsaved question of
  slide {n}" or "Unsaved text of option {o} of slide {n}", with a variant for a deleted slide.
- Negative: given a member without `content.edit` or a window under 768 px, then no panel is offered, as today.

### AC-4: Readiness

- Given a quiz slide with a question that is not blank, 2 to 6 options, no blank option and at least 1 correct option,
  when it is saved, then it is ready and has no issues.
- Negative: given any condition of the **Readiness issues** table, when the slide is saved, then it is not ready and has
  exactly the listed issues, one per blank question or option and at most one at `options`. Each message shows once, at
  the question, at that option, or at the options group.
- Negative: given a presentation with a quiz slide that is not ready, when a host presents it, then the session is refused
  with `409 presentation_not_ready`, as for other slides.
- Two options with the same text do not make a slide not ready.

### AC-5: Copy, duplicate and reorder

- Given a quiz slide, when the slide is duplicated, the presentation is duplicated or copied to another workspace, or
  slides are reordered, then question, option order, texts, ids, correct marks, time limit, notes and readiness are the
  same as before.
- Given a duplicated slide, when the host edits the copy, then the original does not change.
- Negative: given a member without `content.edit`, when they duplicate or reorder, then the answer is `403 forbidden` and
  nothing changes.

### AC-6: Previews

- Given a quiz slide, when any member who can open the presentation looks at the big screen or phone preview, then it shows the question and the
  options in order, and the image, as on content slides. Host edits show at once.
- The previews show no correct marks, because they show what the audience sees before the reveal.
- Display rules:

  | Value | Preview |
  | --- | --- |
  | Question blank | Left out |
  | Option text blank | A placeholder "Option {n}" |
  | Question and all options blank, no image | "Empty slide" |
  | Text over its limit | Shown in full; the preview scrolls, as today |

- Negative: given a question or option that contains markup, then it shows as plain text.

### AC-7: What each role receives

- Given a live quiz slide, when role configs are built, then participants and displays get exactly
  `{ title, multiple, options: [{ id, text }] }` in the phases `open` and `closed`, and each option also has `correct` in
  phase `results`.
- The host gets the full config in every phase, and the host's own big-screen window renders only what `displayConfig`
  returns.
- Given answers, when results are built, then hosts and displays get `{ answered, counts }`, where `answered` is the
  number of active participants who answered and `counts` the number of them who chose each option. No participant gets
  results.
- Given a participant who answered, when the host removes or restores them while the slide is current, then `answered` and
  `counts` leave their answer out or include it again.
- Given no answers, then `answered` is `0` and every option counts `0`.
- Negative: given phase `open` or `closed`, then no `state`, `results` or `feedback` message to a participant or display
  contains `correct`, also after a reconnect or when the host returns to the slide.

### AC-8: Answers that do not fit are refused

- Given an open quiz slide, when a participant sends one known option id, then the ack is `{ "ok": true }`. With several
  correct options, 1 or more known ids are accepted, also when the choice is wrong.
- Negative: given an unknown id, an id from another slide, or several ids when exactly one option is correct, when it is
  sent, then the ack is `invalid_response` and nothing is stored or counted.
- Negative: given no ids, 7 ids, a repeated id, a non-UUID or an extra key, when it is sent, then the ack is
  `invalid_response` and nothing is stored or counted.
- Negative: given a stored answer, when the participant sends another valid one, then the ack is `already_answered` and
  the first stays.

### AC-9: Scoring and feedback

- Given an accepted answer whose ids are exactly the correct set, in any order, when it is scored, then the score is
  `round(1000 - 500 * elapsedMs / limitMs)`. For a limit of 20000 ms:

  | `elapsedMs` | Score |
  | --- | --- |
  | 0 | 1000 |
  | 5000 | 875 |
  | 10000 | 750 |
  | 19999 | 500 |

- Negative: given a wrong option, only some of the correct ones, or a correct set plus a wrong one, then the score is `0`
  at any time.
- Given the reveal, when a participant who answered gets feedback, then it is `{ correct, points }`: `correct` is whether
  the set was exact and `points` the stored score, or `0` when none is stored.
- Negative: given a participant who did not answer, then they get no feedback.

### AC-10: Basic live views

- Given a live session on a quiz slide, when a phone, the host's big screen, a display link or the presenter view shows it
  in phase `open`, `closed` or `results`, then the question and all options show in order, without a console error. The
  big screen also shows the image; the remote shows the question as its title.
- Option texts are a list and shown as plain text. No view offers a way to answer yet, and none marks correct options.
- Given a phone 320 px wide and texts at their maximum length, then nothing scrolls sideways.
- The page around the view (phase text, countdown, answer count, announcements) works as it does for any answering type.
  Until #103, a phone therefore announces "Answers are open" and counts down while it offers no way to answer. This is the
  expected interim behavior.
- Negative: given a config with a missing question or options that are not a list, when a view renders, then it leaves out
  what is missing and does not crash.
- Negative: given a page loaded before this version, when a quiz slide is shown, then it shows the existing "This page is
  out of date" message.

### AC-11: Texts and existing behavior

- All new texts come from the translations. Server English messages are never shown.
- Content slides and sessions work as before. Existing tests change only where they list the built-in types or use the
  server fixture type `quiz`, which gets another name.
- Negative: given a server log line about a quiz slide, then it has no question, option text or answer.

## BDD Scenarios

```gherkin
Feature: Author a quiz question slide

  # AC-1
  Scenario: Add a quiz slide
    Given a host has a presentation open in the editor
    When the host adds a "Quiz question" slide
    Then the slide has an empty question, two empty options, none correct, and a limit of 20 seconds
    And the slide is marked as not ready

  Scenario: The app starts on a plain http origin
    Given a browser without "crypto.randomUUID"
    When the join page loads
    Then the page shows its form

  Scenario Outline: A caller without the right cannot add a quiz slide
    Given <caller>
    When they add a quiz slide through the API
    Then the answer is <answer>
    And no slide is added

    Examples:
      | caller                        | answer                  |
      | a member without content.edit | 403 forbidden           |
      | a non-member                  | 404 workspace_not_found |
      | a signed-out caller           | 401 unauthenticated     |

  Scenario: No quiz slide can be added at the slide limit
    Given a presentation with 100 slides
    When the host opens it in the editor
    Then "Add slide" is disabled

  # AC-2
  Scenario Outline: A config at its limit is stored
    Given a host and a quiz slide
    When the host saves a quiz config with <value>
    Then the slide is stored with <value>

    Examples:
      | value                       |
      | a question of 200 characters |
      | an option of 100 characters |
      | 6 options                   |
      | a time limit of 5 seconds   |
      | a time limit of 120 seconds |

  Scenario Outline: A missing field gets its default
    Given a host and a quiz slide
    When the host saves a quiz config without "<field>" through the API
    Then the slide is stored with "<field>" as <default>

    Examples:
      | field            | default       |
      | title            | an empty text |
      | options          | an empty list |
      | timeLimitSeconds | 20            |

  Scenario Outline: An invalid config is refused
    Given a host and a quiz slide
    When the host saves a quiz config with <problem> through the API
    Then the answer is 400 validation_failed with path "<path>"
    And the stored slide and the presentation version are unchanged

    Examples:
      | problem                               | path                     |
      | a question of 201 characters          | config.title             |
      | a question that is null               | config.title             |
      | 7 options                             | config.options           |
      | the same id for two options           | config.options           |
      | options that are null                 | config.options           |
      | a second option id that is not a UUID | config.options.1.id      |
      | a second option of 101 characters     | config.options.1.text    |
      | a second option text that is null     | config.options.1.text    |
      | a second option without "text"        | config.options.1.text    |
      | a second option without "correct"     | config.options.1.correct |
      | a second option "correct" of null     | config.options.1.correct |
      | an unknown key in the second option   | config.options.1         |
      | an unknown key at the top level       | config                   |
      | a time limit of 4                     | config.timeLimitSeconds  |
      | a time limit of 121                   | config.timeLimitSeconds  |
      | a time limit of 12.5                  | config.timeLimitSeconds  |
      | a time limit of null                  | config.timeLimitSeconds  |

  # AC-3
  Scenario: Build a question with only the keyboard
    Given a new quiz slide in a window 768 pixels wide
    When the host types a question and two options, adds a third option with a text and marks it correct
    And the host moves the third option up
    Then the option is second, is still correct and its "Move up" button has focus
    And "Option 3 moved to position 2 of 3." is announced
    And the slide is saved and ready

  Scenario: Focus goes to the opposite button at the end of the list
    Given a quiz slide with 3 options
    When the host moves the second option up
    Then its "Move up" button is disabled and its "Move down" button has focus

  Scenario: The number of options is limited
    Given a quiz slide with 6 options
    Then "Add option" is disabled and a hint gives the maximum
    When the host removes options until 2 are left
    Then "Remove" is disabled on both

  Scenario Outline: Focus after removing an option
    Given a quiz slide with the options "Red", "Green" and "Blue"
    When the host removes "<removed>"
    Then the text field of "<focused>" has focus

    Examples:
      | removed | focused |
      | Green   | Blue    |
      | Blue    | Green   |

  Scenario Outline: A text over its limit is held
    Given a quiz slide
    When the host types <text>
    Then "<message>" shows at that field
    And the config is not sent

    Examples:
      | text                         | message                                      |
      | a question of 201 characters | The question can be at most 200 characters.  |
      | an option of 101 characters  | An option can be at most 100 characters.     |

  Scenario Outline: An invalid time limit is never sent
    Given a quiz slide with a limit of 20 seconds
    When the host enters "<entry>" as the time limit and leaves the field
    Then "Enter a whole number from 5 to 120. The limit is still 20 seconds." shows at the field
    And no request with another limit is sent
    When the host changes the question
    Then the question is saved with a limit of 20 seconds

    Examples:
      | entry |
      |       |
      | 4     |
      | 121   |
      | 12.5  |

  Scenario Outline: An invalid time limit entry is reset
    Given a quiz slide with a limit of 20 seconds
    And the host entered "4" as the time limit and left the field
    When <event>
    Then the time limit field shows 20 and no message

    Examples:
      | event                                                |
      | the host selects another slide and returns           |
      | the host reloads after another change had a conflict |
      | the host reloads after another change failed         |

  Scenario Outline: No panel without the right to edit or the room for it
    Given <situation>
    When they open a presentation with a quiz slide
    Then the preview shows and no quiz panel is offered

    Examples:
      | situation                              |
      | a member without content.edit          |
      | a host whose window is 767 pixels wide |

  Scenario: Unsaved quiz texts can be copied after a conflict
    Given the host changed the question and the second option of slide 3
    When the save is answered 409 version_conflict
    Then the dialog lists "Unsaved question of slide 3" and "Unsaved text of option 2 of slide 3"

  Scenario: Unsaved texts of a deleted quiz slide say so
    Given the host changed the question of slide 3 and then deleted the slide
    When the save is answered 409 version_conflict
    Then the dialog lists "Unsaved question of deleted slide 3"

  # AC-4
  Scenario Outline: A quiz slide that is not ready says why
    Given a ready quiz slide with two options
    When <change> and the slide is saved
    Then the slide is not ready
    And it has only the issue "<code>" at "<path>"
    And its message shows once, at that place

    Examples:
      | change                          | code                    | path           |
      | the question becomes blank      | question_required       | title          |
      | the second option becomes blank | option_text_required    | options.1.text |
      | no option is correct            | correct_option_required | options        |
      | the second option is taken away | too_few_options         | options        |

  Scenario: Equal option texts are allowed
    Given a ready quiz slide
    When both options get the same text and the slide is saved
    Then the slide is ready

  Scenario: Presenting with a quiz slide that is not ready
    Given a presentation with a quiz slide without a correct option
    When a host presents it
    Then the answer is 409 presentation_not_ready

  # AC-5
  Scenario Outline: Quiz content is kept
    Given a quiz slide with three options, two of them correct, and speaker notes
    When <action>
    Then question, options, ids, correct marks, time limit, notes and readiness are the same as before

    Examples:
      | action                                          |
      | the slide is duplicated                         |
      | the presentation is duplicated                  |
      | the presentation is copied to another workspace |
      | the slides are reordered                        |

  Scenario: Editing a copy leaves the original alone
    Given a duplicated quiz slide
    When the host changes an option of the copy
    Then the original has its old option text

  Scenario Outline: A viewer cannot duplicate or reorder quiz slides
    Given a member without content.edit
    When they <action> through the API
    Then the answer is 403 forbidden
    And nothing changes

    Examples:
      | action                 |
      | duplicate a quiz slide |
      | reorder the slides     |

  # AC-6
  Scenario Outline: The preview shows the question
    Given a quiz slide with a question, the correct option "Jupiter" and a blank second option
    When a member opens the <variant> preview
    Then it shows the question, "Jupiter" and "Option 2"
    And no option is marked correct

    Examples:
      | variant    |
      | Big screen |
      | Phone      |

  Scenario: The preview of a new quiz slide is empty
    Given a new quiz slide without an image
    When a member looks at the preview
    Then it shows "Empty slide"

  Scenario: Markup in an option is plain text
    Given a quiz slide with the option "<b>Red</b>"
    When a member looks at the preview
    Then the preview shows the text "<b>Red</b>"

  # AC-7
  Scenario Outline: Correct options stay hidden before the reveal
    Given a live quiz slide in phase "<phase>"
    When a <role> connects
    Then the options they receive <have> the field "correct"

    Examples:
      | role        | phase   | have        |
      | participant | open    | do not have |
      | participant | closed  | do not have |
      | participant | results | have        |
      | display     | open    | do not have |
      | display     | closed  | do not have |
      | display     | results | have        |

  Scenario: Results count answers without marking the correct option
    Given a live quiz slide that 2 participants answered with the first option
    When the host receives results
    Then 2 answered, the first option counts 2 and every other option counts 0
    And the results do not say which option is correct
    And no participant receives results

  Scenario: Results follow removed and restored participants
    Given a live quiz slide that 2 participants answered with the first option
    When the host removes one of them
    Then 1 answered and the first option counts 1
    When the host restores them
    Then 2 answered and the first option counts 2

  # AC-8
  Scenario: A wrong but fitting choice is accepted
    Given an open quiz slide with two correct options
    When a participant answers with one wrong option
    Then the ack is ok

  Scenario Outline: An answer that does not fit is refused
    Given an open quiz slide with one correct option
    When a participant answers with <ids>
    Then the ack is "invalid_response"
    And nothing is stored or counted

    Examples:
      | ids                         |
      | an unknown id               |
      | an option id of another slide |
      | two known ids               |
      | the same id twice           |
      | no ids                      |
      | 7 ids                       |
      | an id that is not a UUID    |
      | a known id and an extra key |

  Scenario: The first answer counts
    Given an open quiz slide that a participant answered
    When the participant sends another known option
    Then the ack is "already_answered"
    And the first answer stays

  # AC-9
  Scenario Outline: Faster correct answers score more
    Given an open quiz slide with a limit of 20 seconds
    When a participant sends the exact correct set after <ms> ms
    Then the stored score is <score>

    Examples:
      | ms    | score |
      | 0     | 1000  |
      | 5000  | 875   |
      | 10000 | 750   |
      | 19999 | 500   |

  Scenario Outline: Anything but the exact set scores nothing
    Given an open quiz slide where the first and second of three options are correct
    When a participant answers with <choice>
    Then the stored score is 0
    And after the reveal their feedback is not correct with 0 points

    Examples:
      | choice                |
      | only the first option |
      | all three options     |
      | only the third option |

  Scenario: No feedback without an answer
    Given an open quiz slide that a participant did not answer
    When the host reveals the results
    Then that participant receives no feedback

  # AC-10
  Scenario Outline: Every view shows the quiz slide
    Given a live session on a quiz slide in phase "<phase>"
    When the phone, big screen, display link and presenter view show it
    Then each shows the question and all options in order
    And no option is marked correct
    And no console error is logged

    Examples:
      | phase   |
      | open    |
      | closed  |
      | results |

  Scenario: A phone shows an open question without answer controls
    Given a live session on a quiz slide in phase "open"
    When a participant's phone shows it
    Then "Answers are open" is announced and the countdown runs
    And the phone offers no way to answer

  Scenario: The longest texts fit a small phone
    Given a live quiz slide with a question of 200 and 6 options of 100 characters, all without spaces
    When a phone 320 px wide shows it
    Then the question and all options show
    And the page does not scroll sideways

  Scenario: A page from before this version asks for a reload
    Given a phone page that does not know the quiz type
    When the host shows a quiz slide
    Then the phone shows "This page is out of date. Reload it to continue."

  Scenario: A view survives an unreadable config
    Given a quiz slide whose options are not a list
    When a live view renders it
    Then the question shows and the view does not crash

  # AC-11
  Scenario: Quiz text stays out of the logs
    Given a host saves a quiz slide and a participant answers it live
    When the server writes its log
    Then no log line contains the question, an option text or the answer
```

## Test Awareness Matrix

| Category | Applicable? | What to test | Why | Watch out for |
| --- | --- | --- | --- | --- |
| **Unit Tests (Backend)** | Required | `quiz.test.ts` in shared: schemas at their limits, issues, role configs per phase, `acceptsResponse`, score table, exact set, feedback with score `null`, aggregator (add, replace, remove, unknown participant) | AC-1, AC-2, AC-4, AC-7 to AC-9 | Two default configs have different ids. The shared package has no DOM types for `crypto` |
| **Unit Tests (Frontend)** | Required | Panel: add, remove, move, marks, limits, focus, announcements, time limit entry and its reset. Unsaved labels. Previews. Live views in each phase and with an unreadable config. Registries. Start without `crypto.randomUUID` | AC-1, AC-3, AC-4, AC-6, AC-10, AC-11 | Fake timers for autosave. Each change passes a new list, never a mutated one. `SlideEditor` stays mounted on reload |
| **API Integration Tests** | Required | Add, save, refuse, duplicate, copy, reorder and present a quiz slide; real sockets: payload per role and phase, refusals, stored score, feedback | AC-1, AC-2, AC-4, AC-5, AC-7 to AC-9 | Rename the fixture type `quiz` first. Use the real registry for the quiz tests |
| **E2E / Playwright Tests** | Required | One journey: author a ready quiz slide with only the keyboard, at 768 px, reload and find it unchanged; present it and see question and options on phone (320 px), big screen, display link and presenter view | AC-1, AC-3, AC-6, AC-10 | `seedPresentation` makes content slides only. Answering, reveal and restart journeys are #106 |
| **Accessibility (WCAG 2.1 AA)** | Required | Component tests: names with option numbers, linked messages, focus, announcements. E2E: axe on the panel, both previews and the live views | AC-3, AC-4, AC-10 | Unique field ids per row; the options group needs a name so its issue can be linked |
| **Translations / i18n** | Required | Component tests: every new text comes from `en.ts` | AC-11 | Option numbers start at 1, paths at 0. `pseudo.test.tsx` checks for hardcoded text |
| **Role-Based / Authorization** | Required | Integration: add, duplicate and reorder as a member without `content.edit`; add as a non-member and signed out. Component: read-only editor shows previews and no panel | AC-1, AC-3, AC-5 | Rules are unchanged; use `can()` |
| **Security (OWASP)** | Required | Integration: no `correct` before the reveal for participants and displays, also on reconnect; unknown keys and ids refused; logs hold no quiz text. Component: markup is plain text | AC-2, AC-6, AC-7, AC-8, AC-11 | Search whole messages, not only `state.config` |

## Assumptions

- **ASSUMPTION-1** (gap: what a draft may hold): 0 to 6 options can be stored and fewer than 2 is only "not ready". The
  panel never goes below 2.
- **ASSUMPTION-2** (gap: status with an invalid time limit): the entry is never part of the config, so the save status can
  still say "Saved".
- **ASSUMPTION-3** (gap: names of controls outside the rows): "Every control's accessible name includes its option number"
  applies to the controls of the option rows, not to the question, "Add option" or the time limit.
- **ASSUMPTION-4** (gap: option ids on copies): AC-5 keeps them, so two slides can have equal ids. "An id from another
  slide" in AC-8 means an id the current slide does not have.
- **ASSUMPTION-5** (gap: several problems at once): the issues are independent, so a new slide has four: one for the
  question, one for each of the two options, and `correct_option_required` at `options`.
- **ASSUMPTION-6** (gap: "basic live views"): question and options as a plain list. Answer controls, letters, shapes,
  marks and bars come with #103.
- **ASSUMPTION-7** (gap: image on phones): the phone preview shows it and the live phone view does not, as for content
  slides.
- **ASSUMPTION-8** (gap: issues on a new slide): they show at once, as for content slides.
- **ASSUMPTION-9** (gap: blank texts in live views): only ready slides are presented, so no "Option {n}" placeholder is
  needed there; a missing text is left out.
- **ASSUMPTION-10** (gap: wording not given in the AC): the announcements for adding and removing, the maximum hint and the
  field labels are chosen by the implementer in the style of `en.ts`. The deleted variant is "Unsaved question of deleted
  slide {n}", like the existing ones.
- **ASSUMPTION-11** (gap: `limitMs` is `null`): a quiz always has a limit, so this cannot happen; the exact set then scores
  1000.
- **ASSUMPTION-12** (gap: release order): phones cannot answer until #103 (AC-10), which is acceptable on `main`.
- **ASSUMPTION-13** (gap: path of a repeated option id): reported at `config.options`, as in AC-2, not at one of the ids.
- **ASSUMPTION-14** (gap: how the question gets its own unsaved label): the editor module gains an optional, additive
  member for the labels of its `title`, while the `title` rule stays a number. The existing registry test and the content
  label "Unsaved title of slide {n}" then stay as they are, as AC-11 asks.

## Notes for Other Stories

- **#103** relies on: the role config with `multiple`, `correct` only in `results`, `{ optionIds }`,
  `{ answered, counts }` with every option id present, feedback `{ correct, points }`, and `invalid_response` for several
  ids on a one-answer question. It replaces the basic views in `apps/web/src/slides/quiz/`.
- **#107** reuses the option rows, so they are a separate component in which the "Correct" checkbox is optional. The server
  fixture type `poll` needs another name there too.

## Discovered Requirements

None.

**Tracker verdict**: Not needed (approved AC mode).
