# Requirements: 149 — Require a sign-up code or an invitation for new accounts

Type: full-stack. Source: [issue 149](https://github.com/sthirion/synapse/issues/149), snapshot in
`context.md`. AC-001 to AC-016 follow the order of the 16 criteria of the story. The contract of the story
is unchanged; the additions are listed under **Changes from the story**.

## How it works today

| Area | Today | Effect on this story |
| --- | --- | --- |
| Sign-up route | `postRoute` in `auth-routes.ts` parses the strict shared schema, then calls the library with the parsed body only | The check goes between the two. An unknown key is a `400`, so `signUpCode` must be in `signUpRequest` and must be removed from what the library receives |
| Password length | Checked by the shared schema, so it is part of the body step (`400 password_rejected`) | A length failure is answered before the code check. The common-password list and the breach lookup run in the library hook, after it |
| Library limit | 3 sign-ups per IP in 60 seconds, counted in the library | Does not count refused codes. Still applies to accepted codes and to invited sign-ups |
| Client IP | `clientIpKey` in `invitation-limits.ts`: `X-Forwarded-For` with one address; in production, requests without one share one key | The new counter uses the same key |
| Limiter building blocks | `SlidingWindows` and `toCheck` (check and record are separate), `RateLimitedError` with `Retry-After` | Fit the new counter |
| Invitations | `findByToken` finds pending, unexpired tokens by hash. Accepted, declined and revoked ones are deleted, replaced ones get a new hash | One lookup covers expired, revoked, used and unknown |
| Email form | `emailSchema` trims and lowercases, as for stored invitation addresses | Letter case needs no extra rule |
| Invite sign-up | `/signup?next=/invite/<token>`; the address is prefilled from navigation state only and is lost on a reload | The web knows from `next` that there is an invitation, not whether it is still valid |
| Configuration | `readVariable` treats an empty value as unset; `ConfigError` messages hold names and rules only | Fits `SIGNUP_CODE` |
| E2E | One shared server from `playwright.config.ts`, which can also read a developer's `.env`; `e2e/support/own-server.ts` starts a separate server but takes no extra variables | See AC-015 |

## Requirements

| ID | Requirement | Actor | Precondition | Priority | AC |
| --- | --- | --- | --- | --- | --- |
| REQ-AUTH-001 | The system shall let the operator limit account creation with `SIGNUP_CODE` | Operator | Server start | Must | 001, 010, 012 |
| REQ-AUTH-002 | The system shall refuse a sign-up that has neither the right code nor a matching pending invitation, before any other sign-up work | Visitor | A code is set | Must | 003, 004, 005 |
| REQ-AUTH-003 | The system shall limit refused codes per client IP | Visitor | A code is set | Must | 006 |
| REQ-AUTH-004 | The system shall accept a pending invitation for the same address instead of the code | Invited person | A code is set | Must | 007, 008 |
| REQ-AUTH-005 | The system shall leave existing accounts unaffected and keep the code and addresses out of the logs | Host, operator | Any | Must | 009, 011 |
| REQ-AUTH-006 | The sign-up page shall ask for the code when it is needed, accessibly | Visitor | Page open | Must | 002, 004, 008, 013, 014 |
| REQ-AUTH-007 | The setting shall be covered by E2E tests and documented | Developer, operator | - | Must | 015, 016 |

Tracker story of every requirement: 149.

## Contract

### Setting

`SIGNUP_CODE`: 12 to 100 characters (JavaScript string length), no leading or trailing white space. Unset or
empty: sign-up is open. Anything else, white space alone included, stops the start.

### `GET /api/sign-up-options`

Public, no session, no input. Answers `200` with `Cache-Control: no-store`:

```json
{ "codeRequired": true }
```

### `POST /api/auth/sign-up/email`

```json
{
  "email": "ada@example.com",
  "password": "a long enough password",
  "name": "Ada",
  "callbackURL": "/verify-email",
  "signUpCode": "example-code-123"
}
```

`signUpCode` is an optional string, trimmed, at most 100 characters after trimming. Empty after trimming
counts as missing. It is always removed before the library receives the body, also when sign-up is open.

| Answer | When | Body |
| --- | --- | --- |
| `200` | Accepted, or the address already has an account | `{}` as today |
| `400 validation_failed` | Bad body; `signUpCode` not a string or longer than 100 (detail path `signUpCode`) | As today |
| `400 password_rejected` | As today | As today |
| `403 origin_rejected` | Wrong or missing origin | As today |
| `403 sign_up_code_invalid` | Code needed, and missing or wrong | See below |
| `429 rate_limited` | Refused-code limit (this story) or the library limit (as today) | `Retry-After` in whole seconds |

```json
{ "error": { "code": "sign_up_code_invalid", "message": "Sign-up code is missing or invalid." } }
```

The body has no `details` and is identical for a missing code, a wrong code and an unusable invitation.

### Order of checks

1. Origin, then body size (as today).
2. Body schema, including the password length.
3. No `SIGNUP_CODE` set: go to step 7.
4. The `callbackURL` holds the token of a pending, unexpired invitation for the same address: go to step 7. A
   `signUpCode` that was also sent is ignored, and the counter is neither read nor changed.
5. The client IP has 10 refusals in the last 15 minutes: `429 rate_limited`; this try is not counted.
6. Constant-time comparison. Missing or wrong: count one refusal and answer `403 sign_up_code_invalid`.
7. Everything that exists today: library rate limit, password policy, breach lookup, account lookup, mail.

### Authorization

No role or session is involved: both routes are public. The code or the invitation token is the credential.
The options answer reveals only whether a code is needed.

## Acceptance criteria

### AC-001: Open sign-up without a code

Given no `SIGNUP_CODE` (unset or empty), when a visitor signs up, then everything works as it does today, the
options answer is `{ "codeRequired": false }` and the form has no code field.

- Negative: given no `SIGNUP_CODE`, when a request carries a `signUpCode` of up to 100 characters, then it is
  ignored and removed, and the refused-code counter does not change.

### AC-002: Code field on the sign-up page

Given a `SIGNUP_CODE`, when a visitor opens the sign-up page without an invitation, then the options answer
is `{ "codeRequired": true }` with `Cache-Control: no-store`, and the page shows a required field "Sign-up
code" after the password, with a linked hint that the host of the site gives it out.

- Negative: when the visitor submits with an empty or blank code, then no request is sent, the field shows
  "Enter the sign-up code." and gets the focus if it is the first invalid field.
- Edge: whenever the field is shown, with or without an invitation, when the visitor enters more than 100
  characters after trimming, then no request is sent and the field shows a length error.

### AC-003: Right code

Given a `SIGNUP_CODE`, when a visitor signs up with the right code, also with spaces around it, then the
account is created and the verification mail is sent, and the library never receives `signUpCode`.

- Negative: when the code differs only in letter case, then the answer is `403 sign_up_code_invalid`.

### AC-004: Wrong or missing code

Given a `SIGNUP_CODE` and no matching invitation, when a visitor signs up with a wrong, missing or blank
code, then the answer is `403 sign_up_code_invalid`, no account is created, no mail is sent and no breach
lookup is made. The form shows the error at the code field and keeps everything that was typed.

- Order: given a wrong code and a password of valid length that is common or breached, then the answer is
  `403 sign_up_code_invalid`, not `400 password_rejected`.
- Negative: given a `signUpCode` that is not a string or is longer than 100 characters after trimming, then
  the answer is `400 validation_failed` and no refusal is counted.

### AC-005: No account disclosure

Given a wrong or missing code, when the address already has an account, then the status, body and headers
that depend on the outcome are the same as for a new address, and no notice is mailed.

- Contrast: given the right code and an address with an account, then the answer is `200 {}` and the notice
  is mailed, as today.

### AC-006: Limit on refused codes

Given 10 answers `403 sign_up_code_invalid` (missing codes included) to one client IP within any rolling 15
minutes, when another try from that IP needs a code, then the answer is `429 rate_limited` with `Retry-After`
from 1 to 900 seconds, also with the right code. The form shows a message at form level that asks to try
again later and keeps what was typed.

- Boundary: the 10th refusal is still a `403`; the 11th try is the first `429`. A `429` does not extend the
  wait, and a right code does not reset the count.
- Recovery: once the oldest of the 10 refusals is 15 minutes old, the right code works again.
- Given the limit is reached, sign-ups through a valid invitation from that IP still work (within the existing
  library limit), and so do sign-ups from another IP.

### AC-007: Invitation instead of a code

Given a `SIGNUP_CODE` and a pending invitation, when the invited person signs up from its link with the
invited address, in any letter case, then the form shows no code field, no code is needed, the account is
created and the verification mail leads back to the invitation. The sign-up does not use up the invitation.

- Negative: given the same invitation and a wrong `signUpCode` in the request, then the sign-up still
  succeeds and no refusal is counted.

### AC-008: Unusable invitation

Given an expired, revoked, used, replaced or unknown invitation, or another email address than the invited
one, when a person signs up without a code, then the answer is `403 sign_up_code_invalid`, identical in all
these cases, and the form then shows the code field with the error and the focus on it.

- Given the right code in that field, when the person submits again, then the account is created.
- Given an invited person who mistyped the address, when they correct it and leave the code field empty, then
  the form sends the request and the sign-up succeeds.
- Given an invitation in `next`, when the code field is shown, then it is not marked required (no `required`,
  no `aria-required`, no required mark in the label), because it may be submitted empty.

### AC-009: Existing accounts

Given existing accounts, when a code is set or changed and the server restarts, then sign-in, password
reset, resending the verification mail and email changes work as before and ask for no code.

- Negative: given a `signUpCode` in the body of one of those routes, then the answer is
  `400 validation_failed`, as for any unknown field today.

### AC-010: Invalid setting

Given a code that is shorter than 12 characters, longer than 100, padded or only white space, when the server
starts, then it logs `startup_failed` with `SIGNUP_CODE` in `variables`, never the value, sets exit code 1 and
opens no port.

- Boundary: codes of exactly 12 and exactly 100 characters start; 11 and 101 do not.

### AC-011: Logs

Given any sign-up, refusal (`400`, `403`, `429`) or invited sign-up, when the operator reads the server logs,
then they hold neither the configured code, the submitted code, the email address nor the invitation token.

- Negative: given the library call throws during a sign-up, then the logged error holds none of them either.

### AC-012: Startup log

Given a valid configuration, when the server starts, then its `server_started` line has the field `signUp`
with the value `open` or `code_required`.

- Negative: the line never holds the code or its length.

### AC-013: Options request fails or is slow

Given the options request is pending or has failed (network error, error status or unexpected body), when a
visitor uses the sign-up page, then the form is shown without the code field and can be submitted, and no
error about the options request is shown. After a `403 sign_up_code_invalid` the code field appears with the
error, and it stays for the rest of the visit to the page.

- Given a late answer `codeRequired: true` and no invitation in `next`, then the field appears without moving
  the focus or clearing what was typed. With an invitation in `next` it stays hidden until a refusal (AC-007).

### AC-014: Accessibility

Given a visitor with a screen reader or only a keyboard, when the code is refused, then the focus moves to the
code field, which has `aria-invalid="true"` and is linked to its hint and error, and the error is announced
(`role="alert"`), again on every further refusal. The page, with the field and with its error, has no axe
violations (WCAG 2.1 AA) and works from 320 px without horizontal scrolling.

- Negative: given a `429`, then the message is announced and no field is marked invalid.

### AC-015: E2E coverage

Given the E2E suite, when it runs, then it covers a separate server with a code: refused, accepted, and an
invited person without a code. The rest of the suite runs on a server with open sign-up.

- Negative: given a `SIGNUP_CODE` in a developer's `.env` or shell, when the suite runs, then the shared
  server and the other separate servers still have open sign-up.

### AC-016: Documentation

Given the README, `.env.example`, `.github/project-config.md`, `.github/memorybank/decisions.md` and
`CHANGELOG.md` ("Unreleased"), when an operator or developer reads them, then each describes the setting. The
rules (length, no padding, empty means open), the invitation exception and the refused-code limit are in
`.env.example` or the README, and in `decisions.md`.

- Negative: no file holds a real code, and `.env.example` loads with sign-up open.

## UI decision matrix

| Options request | Invitation in `next` | Refused with `sign_up_code_invalid` in this visit | Code field | Empty code on submit |
| --- | --- | --- | --- | --- |
| `codeRequired: false` | Any | No | Hidden | - |
| `codeRequired: true` | No | Any | Shown | Blocked in the form |
| `codeRequired: true` | Yes | No | Hidden | Sent without a code |
| `codeRequired: true` | Yes | Yes | Shown | Sent; the server decides |
| Pending or failed | Any | No | Hidden | Sent without a code |
| Any but `true` | No | Yes | Shown | Blocked in the form |
| Any but `true` | Yes | Yes | Shown | Sent; the server decides |

"Invitation in `next`" means a well-formed invitation path, as `verifyCallbackFor` decides today. A hidden or
empty field is left out of the request.

The field is marked required only in the rows where an empty code is blocked in the form. In every row that
shows the field, a code of more than 100 characters after trimming is blocked in the form.

| Text (English, through `t()`) | Value |
| --- | --- |
| Label | Sign-up code |
| Hint | The host of this site gives out this code. |
| Empty | Enter the sign-up code. |
| Too long | Sign-up code must be at most 100 characters. |
| Refused, missing or wrong | A valid sign-up code is needed. Check the code and try again. |
| Rate limited, on this page | Too many attempts. Try again later. |

## BDD scenarios

```gherkin
Feature: Sign-up with a code or an invitation

  # AC-001
  Scenario: Open sign-up works without a code
    Given the server has no SIGNUP_CODE
    When a visitor signs up with valid details
    Then the account is created and the verification mail is sent
    And the form had no code field

  Scenario: A code sent to an open server is ignored
    Given the server has no SIGNUP_CODE
    When a sign-up request carries any signUpCode of up to 100 characters
    Then the answer is 200
    And the auth library did not receive signUpCode

  # AC-002
  Scenario: The sign-up page asks for the code
    Given the server has a SIGNUP_CODE
    When a visitor opens the sign-up page
    Then the field "Sign-up code" is shown with its hint

  Scenario: The form blocks an empty code
    Given the sign-up page shows the code field
    When the visitor submits valid details with a blank code
    Then no request is sent
    And the field shows "Enter the sign-up code." and has the focus

  # AC-003
  Scenario: The right code with spaces around it is accepted
    Given the server has a SIGNUP_CODE
    When a visitor signs up with the code and spaces around it
    Then the account is created and the verification mail is sent

  Scenario: The code is case-sensitive
    Given the server has a SIGNUP_CODE with letters
    When a visitor signs up with the code in another letter case
    Then the answer is 403 sign_up_code_invalid

  # AC-004
  Scenario Outline: A sign-up without the right code is refused before any other work
    Given the server has a SIGNUP_CODE and the breach lookup is on
    When a visitor signs up with a <code> code and a common password of valid length
    Then the answer is 403 sign_up_code_invalid
    And no account exists, no mail is sent and no breach lookup is made

    Examples:
      | code    |
      | wrong   |
      | missing |
      | blank   |

  Scenario: The form keeps the input after a refusal
    Given the sign-up page shows the code field
    When the visitor submits a wrong code
    Then the error is shown at the code field
    And every field keeps its value

  Scenario: A code that is too long is a validation failure
    Given the server has a SIGNUP_CODE
    When a sign-up request carries a code of 101 characters
    Then the answer is 400 validation_failed for signUpCode
    And no refusal is counted

  # AC-005
  Scenario: A refusal does not show that an address has an account
    Given an address with an account and an address without one
    When both are signed up with a wrong code
    Then both answers have the same status, body and headers that depend on the outcome
    And no mail is sent

  # AC-006
  Scenario: The eleventh try is limited, also with the right code
    Given 10 refused codes from one client IP within 15 minutes
    When a visitor from that IP signs up with the right code
    Then the answer is 429 rate_limited with Retry-After from 1 to 900

  Scenario: The limit ends when the oldest refusal is 15 minutes old
    Given 10 refused codes from one client IP
    When 15 minutes have passed since the first one
    And a visitor from that IP signs up with the right code
    Then the account is created

  Scenario: The limit does not stop invited people or other addresses
    Given 10 refused codes from one client IP within 15 minutes
    When an invited person signs up from that IP through the invitation
    And a visitor from another IP signs up with the right code
    Then both accounts are created

  # AC-007
  Scenario: An invited person needs no code
    Given the server has a SIGNUP_CODE and a pending invitation for "ada@example.com"
    When the invited person signs up from its link as "Ada@Example.com"
    Then the form showed no code field
    And the account is created and the invitation is still pending

  Scenario: A wrong code next to a valid invitation does not matter
    Given a pending invitation for "ada@example.com"
    When a sign-up for that address carries the invitation and a wrong code
    Then the answer is 200 and no refusal is counted

  # AC-008
  Scenario Outline: An unusable invitation does not replace the code
    Given an invitation that is <state>
    When a person signs up from its link without a code
    Then the answer is 403 sign_up_code_invalid
    And the form shows the code field with the error and the focus on it

    Examples:
      | state                     |
      | expired                   |
      | revoked                   |
      | used                      |
      | replaced                  |
      | unknown                   |
      | for another email address |

  Scenario: An invited person corrects a mistyped address
    Given the form shows the code field because the address did not match the invitation
    When the person enters the invited address and leaves the code empty
    Then the account is created

  # AC-009
  Scenario: Existing accounts are unaffected by a code
    Given an account created while sign-up was open
    When the server restarts with a SIGNUP_CODE
    Then sign-in, password reset, resending the verification mail and an email change work without a code

  Scenario: Other auth routes do not take a sign-up code
    Given the server has a SIGNUP_CODE
    When a sign-in request carries a signUpCode
    Then the answer is 400 validation_failed

  # AC-010
  Scenario Outline: An invalid setting stops the start
    Given a SIGNUP_CODE that is <problem>
    When the server starts
    Then it logs startup_failed with SIGNUP_CODE and not the value
    And no port is opened and the exit code is 1

    Examples:
      | problem             |
      | 11 characters long  |
      | 101 characters long |
      | padded              |
      | only white space    |

  # AC-011
  Scenario: The logs hold no code and no address
    Given the server has a SIGNUP_CODE
    When sign-ups are accepted, refused, limited and made through an invitation
    Then the logs hold no configured or submitted code, email address or invitation token

  # AC-012
  Scenario Outline: The start log says how sign-up works
    Given a server with <setting>
    When it starts
    Then the server_started line has signUp "<value>" and no code

    Examples:
      | setting        | value         |
      | no SIGNUP_CODE | open          |
      | a SIGNUP_CODE  | code_required |

  # AC-013
  Scenario: The form works when the options request fails
    Given the server has a SIGNUP_CODE and the options request fails
    When the visitor submits the form
    Then the code field appears with the error
    And a second submit with the right code creates the account

  # AC-014
  Scenario: A refusal is announced and usable with only a keyboard
    Given a keyboard user on the sign-up page at 320 px
    When the code is refused
    Then the focus is on the code field and the error is an alert linked to it
    And the page has no axe violations and no horizontal scrolling

  Scenario: A rate limit marks no field invalid
    Given the refused-code limit is reached
    When the visitor submits the form
    Then the form-level message is announced
    And no field is marked invalid

  # AC-015
  Scenario: A developer's own setting does not change the E2E suite
    Given SIGNUP_CODE is set in the environment of the developer
    When the E2E suite runs
    Then the shared server reports codeRequired false

  # AC-016
  Scenario: The example configuration keeps sign-up open
    Given the values of .env.example
    When the configuration is loaded
    Then sign-up is open
    And the file describes SIGNUP_CODE
```

## Test Awareness Matrix

| Category | Applicable? | What to test | Why | Watch out for |
| --- | --- | --- | --- | --- |
| Unit tests (backend) | Required | Setting bounds; code check (trim, case, missing, different lengths); counter with a fake clock (10th, 11th, expiry, no reset); order of checks; `signUpCode` removed; shared schema; `.env.example` loads open | AC-001, 003, 004, 006, 010, 012, 016 | Constant-time comparison needs equal lengths: compare digests. Check and record without an `await` between them, so parallel tries cannot pass the limit |
| Unit tests (frontend) | Required | Every row of the UI matrix; empty, too long, refused and `429` messages; input kept; late options answer; focus | AC-002, 004, 006, 008, 013, 014 | The field first renders with the refusal, and `useFormSubmit` focuses right after setting state: the focus must also work on that first render |
| API integration tests | Required | Options route; all answers; refusals with an existing and a new address; no mail and no breach lookup; limit per IP; every invitation state; existing account flows with a code set; start with an invalid setting | AC-001, 003 to 012 | Send a separate client IP per test. The library limit of 3 per minute also applies to accepted sign-ups |
| E2E tests | Required | Separate server with a code: refused then accepted, invited person without a code; keyboard only; 320 px | AC-007, 014, 015 | `OwnServer` passes on `process.env` and takes no extra variables yet. Set `SIGNUP_CODE` explicitly (empty by default) there and in `playwright.config.ts`; check the load-test server too |
| Accessibility (WCAG 2.1 AA) | Required | axe with the field and with its error (E2E); alert, `aria-invalid` and description (unit) | AC-014 | The alert must be announced again on a second refusal (`errorKey`) |
| Translations / i18n | Required | The new texts come from `t()` (frontend unit test, pseudo-locale) | AC-002, 004 | `authErrors.rateLimited` says to wait a minute and is shared with other forms: use a separate text here |
| Role-based / authorization | Required | Both routes work without a session; the code or the invitation is the only credential; other address and unusable tokens are refused (integration) | AC-004, 007, 008 | No role check applies |
| Security (OWASP) | Required | No account or invitation disclosure; brute-force limit; no secrets in logs or startup errors; input bounds; origin check first (integration) | AC-004, 005, 006, 008, 010, 011 | A `400` for the password length comes before the code check and discloses nothing |

## Changes from the story

No criterion is dropped and the contract is kept. These points are now explicit:

- AC-004: the password length is part of the body step, so it is answered before the code; the password policy
  and the breach lookup come after it.
- AC-006: missing codes count; rolling window; `Retry-After`; a `429` is not counted; the library limit of 3 per
  minute still applies to invited people; the form's message.
- AC-007 and AC-008: a valid invitation wins over a wrong code; replaced invitations are refused; correcting
  the address works with an empty code field.
- AC-010: white space alone is invalid. AC-011: the logs also hold no invitation token.
- AC-012: the log field and its values. AC-013: pending options request.
- AC-015: the rest of the suite is independent of a developer's `SIGNUP_CODE`.

## Assumptions

- ASSUMPTION-1 (AC-006, "refused codes"): every `403 sign_up_code_invalid` counts, missing codes included,
  because the story gives both the same answer.
- ASSUMPTION-2 (AC-006, window type): rolling and in memory, like the existing failed-try limits; a restart starts
  from zero.
- ASSUMPTION-3 (AC-006, "one address"): the IP key of the invitation limits, including the shared key in production
  for requests without a usable address.
- ASSUMPTION-4 (AC-006, message): the shared text "Wait a minute" is wrong for a 15-minute limit, so the sign-up
  page gets "Try again later" for every `429`.
- ASSUMPTION-5 (AC-002, field position and type): a visible text field after the password with
  `autocomplete="off"`, as it is not a personal secret.
- ASSUMPTION-6 (AC-003, comparison): exact and case-sensitive after trimming, without Unicode normalisation.
- ASSUMPTION-7 (AC-012, log format): a field on the existing `server_started` line; like that line, it is
  written at log level `info`.
- ASSUMPTION-8 (AC-007, "no code is asked for"): the form decides from the invitation path in `next` and does not
  look the invitation up; the server decides on submit.

## Open questions

### Blocking

None.

### Non-blocking

1. Should a missing code count toward the 10 refusals (AC-006)? Options: count every refusal (assumed), or count
   only wrong codes. Counting all is simpler; counting only wrong codes spares people who share an address and
   submit without a code.

## Discovered requirements

None.
