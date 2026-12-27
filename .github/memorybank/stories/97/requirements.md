# Requirements: 97 - Some look-alike nicknames are not treated as the same

- **Type**: bug, `[backend]` (shared package, effect on the join route), effort S
- **Tracker verdict**: Not needed (the acceptance criteria are approved and copied verbatim from `context.md`)
- **Predecessors**: none. **Changes**: the `nicknameKey()` criterion in AC-4 of #34 (see AC-1).

## Bug Verification

Read in the current code: `nicknameKey` in `packages/shared/src/live/nickname.ts` runs NFKC, removes invisible
characters, lowercases and trims. Not reproduced in the app. The approved step order was run in Node on every input
of the AC-1 table: each gives the key in the table, and applying the steps to that key again does not change it.

| Nickname | Code points | Key today | Key wanted |
| --- | --- | --- | --- |
| Precomposed | U+00E9 | U+00E9 | U+00E9 |
| Decomposed | `e` U+0301 | U+00E9 | U+00E9 |
| Decomposed, with an invisible character | `e` U+200B U+0301 | `e` U+0301 | U+00E9 |
| Capital whose accented form has only a lowercase character | `H` U+0331 | `h` U+0331 | U+1E96 |
| The same name in lowercase | U+1E96 | U+1E96 | U+1E96 |

Removing an invisible character and lowercasing can each leave a letter and its mark uncomposed. Normalizing again
after lowercasing covers both.

## Requirements

```text
REQ-LIVE-001: The system shall give two nicknames the same key when, after invisible characters are removed and the
              text is lowercased, they differ only in composed versus decomposed spelling (NFKC).
- Precondition: a nickname that passes nicknameSchema
- Actor: server and web
- Priority: Must
- Tracker Story: 97 (AC-1)

REQ-LIVE-002: The system shall refuse a new person's join when the nickname key is already held in the session, by an
              active or a removed participant.
- Precondition: an active session that is not locked and not full
- Actor: person joining (no account)
- Priority: Must
- Tracker Story: 97 (AC-2, AC-3)

REQ-LIVE-003: The system shall return a participant to the same seat by the participant cookie, whatever nickname key
              is stored.
- Precondition: an active session and an active participant
- Actor: returning participant (no account)
- Priority: Must
- Tracker Story: 97 (AC-4)
```

## Acceptance Criteria

### AC-1: The nickname key is normalized again (replaces the step list in AC-4 of #34)

Given a nickname, when the server or web calls `nicknameKey()`, then the steps are: NFKC, remove invisible characters, lowercase, **NFKC again**, trim. In #34 the steps were: NFKC, remove invisible characters, lowercase, trim. The rest of AC-4 of #34 stays: the set of invisible characters, its `"ada"` examples and the `nicknameSchema` rules.

| Input | Key |
| --- | --- |
| U+00E9; `e` U+0301; `e` U+200B U+0301; `E` U+200B U+0301 | U+00E9 |
| U+1E96; `H` U+0331; `H` U+200B U+0331 | U+1E96 |
| U+AC00; U+1100 U+200B U+1161 (Hangul) | U+AC00 |

Applying `nicknameKey()` to any of these keys returns the same key.

- Negative: given nicknames that differ in a visible mark (`e` and U+00E9), when their keys are compared, then the keys differ.
- Negative: given a nickname of invisible characters only (for example U+200B), when `nicknameSchema` parses it, then parsing still fails.

### AC-2: A look-alike nickname cannot be taken a second time

Given an active session where a participant joined as U+00E9, when a person in another browser sends `POST /api/live/join` with the nickname `e` U+200B U+0301, then the answer is `409 nickname_taken` and no participant is stored. The same holds when the two joins come in the opposite order.

```json
{ "code": "482913", "nickname": "e\u200b\u0301" }
```

The error body is the existing `nickname_taken` body, unchanged. No account is needed; the join code is the credential.

- Negative: given the same session, when a person joins with the visibly different nickname `e`, then the answer is `201` and `participant.nickname` is `e`.
- Negative: given another active session, when a person joins it as `e` U+200B U+0301, then the answer is `201`: keys are compared per session. The nickname is stored and returned as typed; only the key is normalized.

### AC-3: The nickname of a removed participant stays reserved for look-alikes

Given a participant who joined as U+00E9 and was removed by the host, when a person in another browser joins as `e` U+200B U+0301, then the answer is `409 nickname_taken` and no participant is stored.

- Negative: given the removed participant's own browser (its participant cookie), when it joins with any nickname, then the answer is still `403 participant_removed`.

### AC-4: Participants stored before the fix keep their seat

Given an active session with a participant whose stored `nickname_key` is the old key (`e` U+0301), when that participant's browser joins again after the update, then the answer is `200` with the same participant id and nickname. Stored keys are not rewritten, and there is no database migration.

- Negative: given that same stored row, when a person in another browser joins as U+00E9, then the join is accepted (`201`). This known gap exists only for rows with an old key in a session that was active during the update, and ends with that session, at most 8 hours after its start.

## BDD Scenarios

```gherkin
Feature: Look-alike nicknames count as the same nickname

  Scenario Outline: Spellings that look the same share one key
    Given the nickname "<nickname>"
    When the nickname key is computed
    Then the key is "<key>"
    And computing the key of "<key>" gives "<key>"

    Examples:
      | nickname             | key    |
      | U+00E9               | U+00E9 |
      | e U+0301             | U+00E9 |
      | e U+200B U+0301      | U+00E9 |
      | E U+200B U+0301      | U+00E9 |
      | U+1E96               | U+1E96 |
      | H U+0331             | U+1E96 |
      | H U+200B U+0331      | U+1E96 |
      | U+AC00               | U+AC00 |
      | U+1100 U+200B U+1161 | U+AC00 |

  Scenario: A visible accent still tells two nicknames apart
    Given the nicknames "e" and "U+00E9"
    When their nickname keys are computed
    Then the keys differ

  Scenario: A nickname of invisible characters is still refused
    Given the nickname "U+200B"
    When the nickname is parsed
    Then parsing fails

  Scenario Outline: A look-alike of a taken nickname is refused
    Given an active session where a participant joined as "<first>"
    When a person in another browser joins as "<second>"
    Then the answer is 409 "nickname_taken"
    And no participant is stored for the second join

    Examples:
      | first           | second          |
      | U+00E9          | e U+200B U+0301 |
      | e U+200B U+0301 | U+00E9          |

  Scenario: A visibly different nickname is accepted
    Given an active session where a participant joined as "U+00E9"
    When a person in another browser joins as "e"
    Then the answer is 201 with the nickname "e"

  Scenario: The same nickname is free in another session
    Given two active sessions and a participant who joined the first as "U+00E9"
    When a person joins the second session as "e U+200B U+0301"
    Then the answer is 201 with the nickname as typed

  Scenario: A look-alike of a removed participant's nickname is refused
    Given a participant who joined as "U+00E9" and was removed
    When a person in another browser joins as "e U+200B U+0301"
    Then the answer is 409 "nickname_taken"
    And no participant is stored for the second join

  Scenario: The removed participant's own browser is still refused
    Given a participant who joined as "U+00E9" and was removed
    When the same browser joins as "Ada"
    Then the answer is 403 "participant_removed"

  Scenario: A participant with an old key returns to the same seat
    Given an active session with a participant whose stored key is "e U+0301"
    When that participant's browser joins again
    Then the answer is 200 with the same participant id and nickname
    And the stored key is still "e U+0301"

  Scenario: An old key does not reserve the composed spelling
    Given an active session with a participant whose stored key is "e U+0301"
    When a person in another browser joins as "U+00E9"
    Then the answer is 201
```

## Test Awareness Matrix

| Category | Applicable? | What to test, why, and what to watch out for |
| --- | --- | --- |
| Unit Tests (Backend) | Required | **What**: in `packages/shared/src/live/nickname.test.ts`, the AC-1 table, applying the function to its own result, and `e` against U+00E9. In `apps/server/src/live/join-service.test.ts`, the look-alike of a removed participant, and a row whose stored key is set to the old value (return to the seat, and the known gap). **Why**: AC-1, AC-3, AC-4. **Watch out for**: write the code points as `\u` escapes, because editors can compose them silently. The `e` U+200B U+0301 and `H` U+0331 cases must fail before the fix. Parsing of U+200B only is already tested. |
| Unit Tests (Frontend) | Not Applicable | `NicknameForm` uses `nicknameKey` only to detect an empty key, which does not change; `nickname_taken` already has a message. |
| API Integration Tests | Required | **What**: in `apps/server/src/live/live-join.spec.ts`, the look-alike join answers `409 nickname_taken` and stores nothing, in both orders; `e` and the join in another session answer `201`. For AC-4, a row with the old key: `200` for its own browser, `201` for another browser joining as U+00E9. **Why**: AC-2, AC-4. **Watch out for**: the app of this file allows 2 active participants (`CAP`), so a third join answers `session_full`. The existing refusal table always uses the name `Gone`, so it does not fit without a change. The removed participant's own cookie is already covered there. |
| E2E / Playwright Tests | Not Applicable | No UI change. The refusal shown on the phone, with its focus, is already covered in `e2e/join-phone.spec.ts`. |
| Accessibility (WCAG 2.1 AA) | Not Applicable | No UI change. |
| Translations / i18n | Not Applicable | No new or changed text. |
| Role-Based / Authorization | Not Applicable | No permission change. The route stays public, with the join code as the credential. |
| Security (OWASP) | Required | **What**: the integration test of AC-2 and the unit test of AC-3 prove that a hidden character cannot be used to pose as another participant or to reuse a removed nickname. **Why**: AC-2, AC-3. **Watch out for**: never log the nickname or its key; the existing privacy tests stay green. |

## Assumptions

- **ASSUMPTION-1** (two look-alikes already in one session): both stay; nobody is renamed or removed.
- **ASSUMPTION-2** (meaning of "look-alike"): only what the AC-1 steps make equal. Letters of different scripts that
  look the same (Latin `a`, Cyrillic U+0430) keep different keys. So do U+00DF and `SS`: the step is lowercasing, not
  case folding.
- **ASSUMPTION-3** (#34): its text is not edited by this story. AC-1 records the replacement; a short comment on #34
  that points here is up to the user.
- **ASSUMPTION-4** (older design files): `design.md` ("NFKC, lowercased, trimmed") and `tasks.md` ("NFKC, lowercase")
  in `.github/memorybank/features/live-session-engine/` do not change. They are local, gitignored summaries that
  already leave out the removal of invisible characters. AC-1 is the rule where they differ.

## Implementation Notes

- One more `.normalize('NFKC')` between `.toLowerCase()` and `.trim()` in `packages/shared/src/live/nickname.ts`.
  Keep the first NFKC: some characters become a capital letter only through it (for example U+210C becomes `H`), and
  lowercasing must see that letter.
- AC-2 and AC-3 need no server change. `JoinService.join` compares the key within the session, for active and removed
  participants, and throws the existing `NicknameTakenError` (`409 nickname_taken`, "This nickname is already taken.")
  from `apps/server/src/errors.ts`.
- AC-4 needs no server change. A returning browser is found by its participant token before the key is computed.

## Discovered Requirements

- **Look-alike letters of different scripts.** A person can still pose as another participant with a Cyrillic or
  Greek letter that looks Latin. This needs its own rule and data, and a decision on names that are legitimately in
  those scripts. Out of scope here.

## Open Questions

None. The two questions of the refinement draft (where to normalize again, and whether to recompute stored keys) are
settled by the approved AC-1 and AC-4.
