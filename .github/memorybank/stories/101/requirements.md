# Requirements: 101 — Slide editor saves structured values

- **Story**: <https://github.com/sthirion/synapse/issues/101>
- **Mode**: Approved AC. The criteria below are copied verbatim from `context.md`.
- **Scope**: frontend (`apps/web`). No API change.
- **Tracker verdict**: Not needed

## Requirements

The actor is a host whose role has `content.edit`, in a window of at least 768 px, with a presentation open in the editor.
All requirements trace to story 101.

| ID | The system shall | Precondition | Priority | AC |
| --- | --- | --- | --- | --- |
| REQ-EDITOR-001 | save strings, numbers, booleans, lists and objects from a slide panel unchanged, through the existing save queue | A panel is shown | Must | AC-1 |
| REQ-EDITOR-002 | keep a focused or unsaved nested value when a server answer arrives | A save is in flight | Must | AC-2 |
| REQ-EDITOR-003 | hold a config while a declared text inside a list is over its limit | The slide type declares the limit | Must | AC-3 |
| REQ-EDITOR-004 | show readiness issues at declared nested fields | The saved slide has issues | Must | AC-4 |
| REQ-EDITOR-005 | show a refusal at the declared field that the server names | A save was answered `400 validation_failed` | Must | AC-5 |
| REQ-EDITOR-006 | list unsaved nested texts in the conflict dialog and failure notice | Saving has stopped | Must | AC-6 |
| REQ-EDITOR-007 | keep the behavior of content slides, except where AC-5 and AC-6 say otherwise | A content slide is shown | Must | AC-7 |

## Acceptance Criteria

"Path" is a dot-joined path inside the config, with zero-based list positions: `options.1.text` is the text of the second
option. "Test type" is a slide type used only in tests: `{ title, options: [{ id, text, correct }], timeLimitSeconds }`.

### AC-1: Structured values are saved

- Given a panel, when it calls `onChange(name, value)` with a top-level config field and a string, number, boolean, list or
  object, then the panel and preview show the value at once, and after the usual 800 ms pause one PATCH sends the whole
  config with that value, its JSON types and list order unchanged.
- Given several changes to one slide within the pause, when it ends, then one PATCH carries the latest value of each field.
- Given an empty list, `0` or `false`, when it is saved, then it is sent as it is, not left out or replaced.
- Negative: given a PATCH that fails with a network error, 429 or 5xx, when it is retried, then the same body is sent, and a
  nested change made meanwhile is sent in a later PATCH.

### AC-2: A server answer does not overwrite nested edits

- Given a nested field with focus, or a config change that is not saved yet, when the answer to an earlier save arrives, then
  the whole top-level field that contains it keeps the local value.
- Given a nested field that loses focus with nothing unsent, then its top-level field takes the server's value.
- Negative: given `onFocus` or `onBlur` with a path such as `options.1.text`, when the slide is next saved, then the config
  has no key that the panel did not set.

### AC-3: Length limits inside lists

- Given a slide type that declares a limit for the text of every option, when any option text is over it (counted in code
  points), then no PATCH with that config is sent and the status is "Some changes can't be saved". Notes are still sent.
- Given an option text over its limit, then the panel shows the type's own "too long" message at that text, as an alert linked
  to the field. While it shows, it replaces a readiness issue (AC-4) or refusal message (AC-5) at the same field.
- Given that text is shortened to exactly the limit, or its option is removed, then the config is saved after the pause.
- Negative: given a value that is missing or not a text where a text is declared, then the editor does not crash and does not
  hold the config because of it.

### AC-4: Readiness issues at nested fields

- Given a saved slide whose `issues` hold `options.1.text` with a code the slide type knows, when the panel shows, then the
  translated message is at the second option's text only, and linked to it for screen readers.
- Given an issue on a declared field that is not a text, such as `options` or `timeLimitSeconds`, then the panel receives its
  message under that path.
- Negative: given an issue with an undeclared path (`options.1.other`, `options.x.text`) or an unknown code, then "This slide
  is not ready to present." shows once at the top of the slide editor, and no field shows a message.

### AC-5: A refused value shows at its field

- Given a slide save answered with `400 validation_failed` and a detail path `config.options.1.text`, when the slide is shown,
  then the second option's text shows "This value could not be saved." and is linked to it, next to the existing notice "Your
  changes could not be saved." with its "Reload" button.
- Given details for several declared fields, then each of them shows the message once. It replaces a readiness issue at the
  same field.
- Given the message is for a slide that is not selected, when the host selects that slide, then the message is there.
- Given the host changes the top-level field that contains the refused value, or reloads, then the message is gone. Saving
  stays stopped until "Reload", as today.
- Given the host changed that top-level field after the refused request was sent (for example moved, removed or retyped an
  option), when the 400 arrives, then no field in it shows the message and only the notice shows.
- Negative: given a detail with path `config`, an undeclared path or no details, then only the existing notice shows. The
  server's English message is never shown.

### AC-6: Conflict and failed save

- Given an unsaved option text, when a save is answered `409 version_conflict` or fails for good, then the conflict dialog or
  failure notice lists that text in a read-only field that can be selected and copied, with a label that names the option and
  the slide by number.
- Given several unsaved option texts, then each has its own field and label. Texts equal to the server's are not listed.
- Given a slide deleted locally with unsent option texts, then they are listed and marked as from a deleted slide, as today.
- Given unsaved values that are not texts (a mark, a number, the order), then they are not listed one by one. The closing
  sentence covers them: "Other unsaved changes (added, moved or deleted slides, slide settings, images) will be lost."
- Given "Reload" succeeds, then the panel shows the server's nested values and nothing is pending.
- Negative: given "Reload" fails, then the dialog or notice stays open with the unsaved texts.

### AC-7: Content slides are unchanged

- Given a content slide, when its title or body is edited, held, saved, refused or in conflict, then requests, statuses, labels
  and messages are as before, except for the message of AC-5 at a refused field and the closing sentence of AC-6.
- Given the existing editor unit and E2E tests, when they run, then they pass without a changed assertion.
- Negative: given a member without `content.edit`, or a window under 768 px, then no panel is offered, as before.

New texts go through i18n.

### Display rules

| Value at a declared text path | Counts for the limit | Listed as unsaved |
| --- | --- | --- |
| Text that differs from the server's | Yes | Yes |
| Text equal to the server's | Yes | No |
| Emptied text that the server has | Yes (0) | Yes, as an empty field, as today |
| Missing, or not a text | No | No |
| Blank text of a new option | Yes (0) | No |

## BDD Scenarios

Scenarios for AC-1 to AC-6 use the test type unless they name a content slide.

```gherkin
Feature: Slide editor saves structured values

  # AC-1
  Scenario Outline: A structured value is saved with its JSON type
    Given a host edits a slide of the test type
    When the panel calls onChange with "<name>" and <value>
    Then the panel and the preview show the value at once
    And one PATCH with the whole config, holding <value>, is sent 800 ms later

    Examples:
      | name             | value                                                                                |
      | title            | "Capitals"                                                                           |
      | timeLimitSeconds | 0                                                                                    |
      | options          | []                                                                                   |
      | options          | [{"id":"b","text":"B","correct":false},{"id":"a","text":"A","correct":true}]         |

  Scenario Outline: The save queue sends any JSON value unchanged
    Given a config field "extra" of a slide
    When the panel calls onChange with "extra" and <value>
    Then the PATCH config holds "extra" with exactly <value>

    Examples:
      | value                 |
      | false                 |
      | {"shuffle":true,"n":2} |

  Scenario: Changes within the pause are sent together
    Given a host edits a slide of the test type
    When the host changes the options twice and the time limit once within 800 ms
    Then one PATCH holds the latest options and the time limit

  Scenario Outline: A retry sends the same body
    Given a PATCH with an option text "One" failed with <failure>
    When the host changes that text to "Two" before the retry
    Then the retry sends the body with "One"
    And a later PATCH sends "Two"

    Examples:
      | failure         |
      | a network error |
      | status 429      |
      | status 503      |

  # AC-2
  Scenario: A focused option keeps the whole list
    Given the second option's text has focus and nothing is unsaved after the save in flight
    When the save is answered with different options and a different title
    Then all options keep their local values
    And the title takes the server's value

  Scenario: An unsaved change keeps the list
    Given a save is in flight and the host has since marked another option as correct
    When the answer to that save arrives
    Then the options keep the local values

  Scenario: Leaving a nested field takes the server's list
    Given the second option's text has focus, nothing is unsent and the server holds different options
    When the field loses focus
    Then the options are the server's options

  Scenario: Focus and blur with a path add no config key
    Given the panel called onFocus and onBlur with "options.1.text"
    When the title is changed and saved
    Then the PATCH config has only the keys title, options and timeLimitSeconds

  # AC-3
  Scenario: An option text over its limit holds the config but not the notes
    Given an option text is one code point over its limit
    And the host also changed the notes
    When the pause ends
    Then a PATCH with only the notes is sent
    And the status is "Some changes can't be saved"
    And the type's "too long" message is an alert linked to that option's text

  Scenario Outline: A held config is saved once it fits
    Given an option text over its limit holds the config
    When the host <change>
    Then the config is saved after the pause

    Examples:
      | change                                                  |
      | shortens the text to exactly the limit, in emoji         |
      | removes that option                                      |

  # Proves the precedence: nothing is unsaved, so A-11 does not hide the issue.
  Scenario: The "too long" message replaces a readiness issue
    Given a loaded slide whose second option's text is over its limit
    And the slide has a known issue at "options.1.text"
    When the slide is shown
    Then only the "too long" message shows at that text

  # Outcome check only: the change itself already clears the refusal (AC-5, A-7).
  Scenario: Making a refused text too long leaves one message
    Given the second option's text shows "This value could not be saved."
    When the host makes that text too long
    Then only the "too long" message shows at that text

  Scenario Outline: A malformed value does not hold the config
    Given a config whose options are <options>
    When the host changes the title
    Then the editor does not crash
    And the config is saved after the pause

    Examples:
      | options       |
      | missing       |
      | "text"        |
      | [null]        |
      | [{"text":42}] |

  # AC-4
  Scenario: A readiness issue shows at its option
    Given a saved slide with an issue at "options.1.text" and a code the test type knows
    When the slide is shown
    Then the translated message is linked to the second option's text
    And no other option shows it

  Scenario Outline: An issue on a field that is not a text reaches the panel
    Given a saved slide with a known issue at "<path>"
    When the slide is shown
    Then the panel receives the message under "<path>"

    Examples:
      | path             |
      | options          |
      | timeLimitSeconds |

  Scenario Outline: An issue without a place shows once at the top
    Given a saved slide with an issue at "<path>" with <code>
    When the slide is shown
    Then "This slide is not ready to present." shows once at the top
    And no field shows a message

    Examples:
      | path            | code            |
      | options.1.other | a known code    |
      | options.x.text  | a known code    |
      | options.1.text  | an unknown code |

  Scenario Outline: A nested issue is hidden while its list has unsaved changes
    Given a saved slide with a known issue at "options.1.text"
    When the host <change>
    Then no option shows the readiness message
    And "This slide is not ready to present." does not show at the top

    Examples:
      | change                                               |
      | moves the second option to the first place           |
      | removes the first option                             |
      | makes the first option too long, so the config is held |

  Scenario: Nested issues follow the server's answer
    Given the host moved the second option, which has an issue, to the first place
    When the save is answered with an issue at "options.0.text"
    Then the message shows at the first option's text only

  Scenario: An issue on the list itself stays while the list has unsaved changes
    Given a saved slide with a known issue at "options"
    When the host moves an option
    Then the panel still receives the message under "options"

  # AC-5
  Scenario: Refused values show at their fields
    Given the second option's text has a readiness issue
    And the host changed only the title
    When the save is answered 400 validation_failed for "config.options.1.text" and "config.title"
    Then each of the two fields shows "This value could not be saved." once, linked to it
    And the readiness issue does not show at the second option's text
    And the notice "Your changes could not be saved." shows with "Reload"

  Scenario: A refused value that is not a text reaches the panel
    When a save is answered 400 validation_failed for "config.timeLimitSeconds"
    Then the panel receives "This value could not be saved." under "timeLimitSeconds"
    And the notice "Your changes could not be saved." shows with "Reload"

  Scenario: A refusal waits on a slide that is not selected
    Given the host selected slide 2 before the save of slide 1 was refused
    When the host selects slide 1
    Then the refused field shows "This value could not be saved."

  Scenario: Changing the list clears its refusal but does not resume saving
    Given the second option's text shows "This value could not be saved."
    When the host changes the first option
    Then the message is gone
    And no request is sent until the host chooses "Reload"

  Scenario: Reload clears a refusal
    Given an option text shows "This value could not be saved."
    When the host chooses "Reload" and it succeeds
    Then the message is gone

  Scenario Outline: A late refusal is not shown at a changed list
    Given a save with a value the server refuses at "config.options.1.text" is in flight
    When the host <change> and then the 400 arrives
    Then no option shows the message
    And the notice shows

    Examples:
      | change                    |
      | moves the second option   |
      | removes the second option |
      | retypes the second option |

  Scenario Outline: A refusal without a declared field shows only the notice
    When a save is answered 400 validation_failed with <details>
    Then only the notice "Your changes could not be saved." shows
    And the server's message is not on the page

    Examples:
      | details                                |
      | a detail with path "config"            |
      | a detail with path "config.options.1.other" |
      | no details                             |

  Scenario: A refused title of a content slide shows at the title
    Given a content slide
    When its save is answered 400 validation_failed for "config.title"
    Then the title shows "This value could not be saved."
    And the notice "Your changes could not be saved." shows with "Reload"

  # AC-6
  Scenario Outline: Unsaved option texts can be copied
    Given the host changed the texts of options 1 and 3 of slide 2, but not of option 2
    When the save is answered <answer>
    Then the <place> lists two read-only fields
    And their labels name option 1 and option 3 of slide 2

    Examples:
      | answer                | place           |
      | 409 version_conflict  | conflict dialog |
      | 400 validation_failed | failure notice  |

  Scenario: Texts of a deleted slide are marked
    Given slide 1 has a changed option text that is not sent yet
    When the host deletes slide 1 and the queued save is answered 409 version_conflict
    Then the dialog lists the text with a label that names the deleted slide

  Scenario: Emptied, new blank and non-text values
    Given the host emptied option 1, added a blank option, marked an option as correct and changed the time limit
    When the save is answered 409 version_conflict
    Then the dialog lists only option 1, as an empty field
    And it says "Other unsaved changes (added, moved or deleted slides, slide settings, images) will be lost."

  Scenario: The text of a new option is listed
    Given slide 2 has two saved options and the host added a third with the text "Rome"
    When the save is answered 409 version_conflict
    Then the dialog lists only "Rome", with a label that names option 3 of slide 2

  Scenario: Moving options lists no text
    Given the host only moved option 3 to the first place
    When the save is answered 409 version_conflict
    Then the dialog lists no option text

  Scenario: Reload shows the server's values
    Given the conflict dialog is open
    When the host chooses "Reload" and it succeeds
    Then the panel shows the server's options
    And nothing is pending

  Scenario Outline: A failed Reload keeps the texts
    Given a save was answered <answer> and the <place> lists an unsaved option text
    When the host chooses "Reload" and it fails
    Then the <place> stays open and still lists the text

    Examples:
      | answer                | place           |
      | 409 version_conflict  | conflict dialog |
      | 400 validation_failed | failure notice  |

  # AC-7
  Scenario: A content slide is edited as before
    Given a content slide
    When the host changes its title and body
    Then one PATCH holds both texts and the status goes from saving to saved
    And after a version conflict the labels are "Unsaved title of slide 1" and "Unsaved body of slide 1"

  Scenario Outline: No panel is offered without editing
    Given <situation>
    When the presentation is opened
    Then no editor panel is shown

    Examples:
      | situation                       |
      | a member without content.edit   |
      | a host in a window 767 px wide  |
```

## Test Awareness Matrix

E2E limit: the built app ships only the `content` type. `createSlideEditorRegistry` rejects an editor for a type that is
not in the shared registry, and the server refuses unknown types too. Nothing in E2E can therefore render a list panel.
AC-1 to AC-4 and the option parts of AC-5 and AC-6 are proven by unit and component tests only. Do not ship the test type to
widen E2E cover; stories 102, 106 and 107 bring real list panels.

| Category | Applicable? | What to test | Why | Watch out for |
| --- | --- | --- | --- | --- |
| **Unit Tests (Backend)** | Not Applicable | — | No server change | — |
| **Unit Tests (Frontend)** | Required | Unit (Vitest): store queue, merge, focus and blur, limits, refusals, unsaved list; path matching; hiding of stale nested issues (A-11). Component: a test-type panel in the editor page with its messages, dialog and notice | AC-1 to AC-7 | Fake timers for the 800 ms pause. The registry is a module constant, so the test type needs a mock or injection. Include malformed values and code points |
| **API Integration Tests** | Not Applicable | — | No API change; the server already joins Zod paths with dots and adds `config.` | — |
| **E2E / Playwright Tests** | Required | E2E, content slides only: (1) a PATCH stubbed with 400 at `config.title` shows the message at the title and the notice, and Reload clears it; (2) the conflict dialog shows the new closing sentence; (3) the existing editor specs pass unchanged, including the keyboard journey and the 768 px limit | AC-5, AC-6, AC-7 | The client holds over-limit text, so the 400 needs `page.route`. Add assertions; do not change existing ones |
| **Accessibility (WCAG 2.1 AA)** | Required | Component: each message is in the accessible description of its field, "too long" is an alert, unsaved fields have unique labels. E2E: axe on the refused content title, and "Reload" by keyboard | AC-3 to AC-6 | Field ids in the unsaved list are built from field and slide today, so several options of one slide would collide |
| **Screen reader check** | Recommended | Manual: hear the messages at nested fields | AC-3 to AC-5 | Only possible in the app once story 102 ships a list panel |
| **Translations / i18n** | Required | Component: the refusal message, option labels (normal and deleted slide) and closing sentence come from `apps/web/src/i18n/en.ts` | AC-5, AC-6, "New texts go through i18n" | Never show the detail's `message` |
| **Role-Based / Authorization** | Required | Component and E2E: the existing viewer and narrow-window tests pass unchanged | AC-7 | No new permission; `content.edit` stays the only gate |
| **Security (OWASP)** | Required | Component: the server's detail message is not rendered. Unit: a path with an inherited name such as `constructor` or `__proto__` matches no declared field | AC-4, AC-5 | Use own-property checks, as `placeIssues` does. The server stays the validator |
| **Performance** | Not Applicable | — | No target in the story; the queue and pause are unchanged | — |

## Assumptions

- **A-1 (AC-3, AC-4: how a type declares nested fields)**: the shape is a design choice. It must express "the text of every
  option" and fields without a length limit. The flat `fields` of the content editor keep working.
- **A-2 (AC-6: which server text an option is compared with)**: options are matched by `id`, not by position. Otherwise a
  move would list unchanged texts, against "the order" in AC-6. List items without an `id` are matched by position.
  A new option has no server counterpart: its text is listed when it is not blank, and not listed when it is blank.
- **A-3 (AC-6: option number in the label)**: it is the 1-based position in the local list, as for slides today. For a
  deleted slide it is the position in its unsent list.
- **A-4 (AC-6: label wording)**: the slide type supplies the label through i18n, in the pattern of "Unsaved body of slide
  2", for example "Unsaved text of option 1 of slide 2" and "Unsaved text of option 1 of deleted slide 2".
- **A-5 (AC-6: removed option)**: an option the host removed is not listed; the closing sentence covers it.
- **A-6 (AC-6: held text of a deleted slide)**: text over its limit is dropped when its slide is deleted, "as today"
  (`EditorStore.remove`). Only queued texts are listed.
- **A-7 (AC-5: "changed")**: any `onChange` for the top-level field counts as a change, even when it restores the old value.
- **A-8 (AC-5: details outside the config)**: a detail such as `notes` or `imageAlt` counts as an undeclared path, so only
  the notice shows.
- **A-9 (AC-1: values)**: panels pass JSON values and a new list or object for each change. They do not mutate `config`.
- **A-10 (AC-3 and AC-7: content title too long with a readiness issue)**: a content field shows both messages today. AC-3
  sets the order for option texts and AC-7 keeps content messages as before, so readiness issues on content fields stay
  as they are. The refusal message is new, so "too long" replaces it on content fields too.
- **A-11 (AC-4: stale positions)**: issues carry positions in the list the server last returned, and `EditorStore.merge`
  refreshes them only on a server answer. An issue at a declared path inside a list is therefore hidden, also from the top
  of the editor, while the local value of its top-level field differs from the server's last answer. This includes a held
  config and a list kept because of focus. It shows again once the two are equal. Issues on a top-level field (`options`,
  `timeLimitSeconds`, `title`, `body`) are not hidden, so content slides behave as today (AC-7).

## Findings in the Current Code

These are gaps the story closes, not conflicts with the criteria:

- `EditorStore.blur` and `merge` use the text after `config.` as a config key, so `options.1.text` would add a key of that
  name (AC-2).
- `configTooLong` and `placeIssues` look up flat field names only (AC-3, AC-4).
- `EditorStore.fail` drops the details of a refused PATCH (AC-5).
- `unsavedTexts` knows only the `title` and `body` of a config (AC-6). An existing test compares its result for content
  slides with `toEqual`, so the entries for content must keep their exact shape (AC-7).
- `editor.unsaved.lost` lacks "slide settings". Existing tests check only "will be lost", so the new sentence breaks none.

## Discovered Requirements

None.

## Open Questions

None. No approved criterion conflicts with the code.
