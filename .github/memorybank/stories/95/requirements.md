# Requirements: 95 — Tighten the live journey tests

## Scope

Test code only, under `e2e/`. No change to `apps/` or `packages/`, to API contracts or to UI text.
Dependency: #92 is merged, so the story can start. Findings below come from reading the code; no test was run.

## Current State per Criterion

| AC | Tracker criterion | State today | Evidence |
| --- | --- | --- | --- |
| AC-1 | Phone reloaded while blank | Not covered | `live-controls.spec.ts`, "host locks joining, hides the banner, blanks and ends": phones are compared after the blank, but the only phone reload is after the session ended |
| AC-2 | Others stay connected | Partly | `live-controls.spec.ts`, "host replaces the display link": phone and host window both receive the next slide, but the banner is checked only on the host window and only at the end, so a drop that recovered passes |
| AC-3 | Disposal is tested | Not covered | `support/own-server.ts` `dispose()` has no test; `live-restart.spec.ts` only checks `running` after a failed start |
| AC-4 | Raised time limit | Not covered | `live-layout.spec.ts` has no `test.slow()` or `setTimeout`, so its three tests use the 30 s default |
| AC-5 | Blocker fails clearly | Not covered | `live-restart.spec.ts`: `blocker.listen(...)` has no `error` handler, so the promise never settles on a listen error |
| AC-6 | One shared theme and axe helper | Not met | The same loop is in `support/phone.ts`, `support/bigscreen.ts`, `live-accessibility.spec.ts` and inline in `editor-journeys.spec.ts` |

No criterion is fully satisfied.

## Requirements

Actor for all: the E2E suite, run by a developer or CI. Tracker story: 95.

- REQ-E2E-001 (Must): The suite shall verify that a phone reloaded during a blank big screen shows the current slide. Precondition: live session, joined phone.
- REQ-E2E-002 (Must): The suite shall detect any connection loss of the phone or the host window while the display link is replaced. Precondition: both are connected.
- REQ-E2E-003 (Must): The suite shall verify that disposing the restart server stops its process and removes its data folder. Precondition: the server was created.
- REQ-E2E-004 (Must): Every test in `live-layout.spec.ts` shall have a time limit of at least three times the default. Precondition: default limit of 30 s.
- REQ-E2E-005 (Must): The port blocker shall fail with the port and the cause when it cannot listen. Precondition: the port is in use.
- REQ-E2E-006 (Should): The light and dark theme check with axe shall exist once under `e2e/support/`. Precondition: the page follows the system theme.

## Acceptance Criteria

### AC-1: Phone reloaded while the big screen is blank

Given a live session on a slide with a joined phone, and the host has blanked the big screen so that both big screens show "The host has blanked the screen", when the phone's page is reloaded, then the phone shows "Look at the screen" and the title of the current slide.

- Negative: Given the same state, when the phone has reloaded, then it does not show "The host has blanked the screen", the slide's body text or the join form, and both big screens are still blank.

### AC-2: Others stay connected when the display link is replaced

Given a phone and the host's big-screen window that are connected, and a watch on both that starts before the host confirms "Create and copy", when the host replaces the display link and then moves to the next slide, then both show the next slide without a reload, and the watch reports that "Reconnecting..." never appeared on either page.

- Negative: Given a watched phone and a watched host big-screen window, when the connection of each is dropped and restored so that "Reconnecting..." is already gone at the time of the check, then the watch reports the drop on each page.

### AC-3: Disposing the restart server

Given a restart server that has started and answers on its port, when it is disposed, then a test asserts that its process has exited, that a connection to its port is refused and that its data folder no longer exists.

- Negative: Given a restart server that was created but never started, when it is disposed, then the call resolves without an error and its data folder no longer exists.

### AC-4: Time limit of the layout tests

Given the default limit of 30 seconds per test, when any test in `live-layout.spec.ts` runs, then its time limit is at least 90 seconds (three times the default, as `test.slow()` gives).

- Verification: by code review, not by a test: each of the two `describe` blocks in the file calls `test.slow()` at its top level, so all three tests are covered.

- Negative: Given a layout assertion that does not hold, when the test runs, then it still fails on that assertion; the assertions and their own wait times are unchanged (also verified by code review).

### AC-5: The port blocker cannot listen

Given the port chosen for the restart server is already in use, when the test's blocker tries to listen on it, then the test fails at that step, before its time limit, with a message that names the port and the cause (for example `EADDRINUSE`), and the restart server is not started.

- Negative: Given the port is free, when the blocker listens, then the existing check still passes: the restart server's start is rejected with its port and `EADDRINUSE`, and no process is left.

### AC-6: One shared theme and axe check

Given a spec or helper that checks a page with axe in the light and the dark system theme, when it runs that check, then it calls one shared helper under `e2e/support/` that, for each theme, sets the colour scheme, waits for the expected page background and runs axe. The loops in `support/phone.ts`, `support/bigscreen.ts`, `live-accessibility.spec.ts` and `editor-journeys.spec.ts` are replaced by it, and each caller keeps its strictness: every violation for phone and big-screen states, serious and critical ones for the other two, and a black background for a blank big screen. The check in `editor-journeys.spec.ts` that the conflict dialog is visible is also kept: it still runs in each theme and viewport, after the theme switch and before axe.

- Negative: Given a page with text whose contrast is too low in the dark theme only, when the shared helper checks it, then it fails and the message names the dark theme and the `color-contrast` rule.

## BDD Scenarios

```gherkin
Feature: Live journey tests catch regressions

  Scenario: Phone reloaded while the big screen is blank shows the current slide
    Given a live session on a slide with a joined phone
    And the host has blanked the big screen
    When the phone is reloaded
    Then the phone shows "Look at the screen" and the title of the current slide

  Scenario: Reloaded phone does not take over the blank state
    Given a live session with a blank big screen and a joined phone
    When the phone is reloaded
    Then the phone does not show "The host has blanked the screen"
    And both big screens are still blank

  Scenario: Phone and host window stay connected when the display link is replaced
    Given a connected phone and host big-screen window that are both watched
    When the host replaces the display link
    And the host moves to the next slide
    Then both show the next slide
    And the watch reports no "Reconnecting..." on either page

  Scenario Outline: Watch reports a drop that has already recovered
    Given a watched <page> in a live session
    When its connection is dropped and restored
    And "Reconnecting..." is no longer shown
    Then the watch reports the drop

    Examples:
      | page                   |
      | phone                  |
      | host big-screen window |

  Scenario: Disposing a running restart server
    Given a restart server that answers on its port
    When it is disposed
    Then its process has exited
    And a connection to its port is refused
    And its data folder does not exist

  Scenario: Disposing a restart server that never started
    Given a restart server that was created but not started
    When it is disposed
    Then no error is raised
    And its data folder does not exist

  Scenario: Layout tests have a raised time limit
    Given a default time limit of 30 seconds
    When a test in live-layout.spec.ts runs
    Then its time limit is at least 90 seconds

  Scenario: Layout regression still fails with the raised limit
    Given a phone page that scrolls sideways
    When the layout test checks it
    Then the test fails on the overflow assertion

  Scenario: Blocker cannot listen on a taken port
    Given another listener on the port
    When the blocker tries to listen on it
    Then it fails with the port and "EADDRINUSE"

  Scenario: Restart server reports a port held by the blocker
    Given the blocker listens on the restart server's port
    When the restart server is started
    Then the start is rejected with the port and "EADDRINUSE"
    And no server process is left

  Scenario: Shared check passes an accessible page in both themes
    Given a live page without violations
    When the shared theme and axe check runs
    Then it passes for the light and the dark theme

  Scenario: Shared check names the theme that fails
    Given a page with text that is too faint in the dark theme only
    When the shared theme and axe check runs
    Then it fails and names the dark theme and "color-contrast"

  Scenario: Conflict dialog stays visible in both themes
    Given the editor shows the conflict dialog
    When the shared theme and axe check runs in each viewport
    Then the dialog is visible in the light and the dark theme before axe runs
```

## Test Awareness Matrix

| Category | Applicable? | What to test, why and what to watch out for |
| --- | --- | --- |
| Unit Tests (Backend) | Not Applicable | No server code changes |
| Unit Tests (Frontend) | Not Applicable | No web code changes |
| API Integration Tests | Not Applicable | No API changes |
| E2E / Playwright Tests | Required | AC-1 to AC-3, AC-5 and AC-6, at E2E level; the AC-4 time limit is verified by code review of `test.slow()` in both `describe` blocks. Extend the two journeys in `live-controls.spec.ts`; add tests for the drop watch, disposal, the blocker and the shared helper. Watch out: start the watch before the link is replaced and read it after the next slide arrived; prove it on both pages, because the phone mounts a new "Reconnecting..." element while the host window (`BigScreenSession.tsx`) changes the text of one that stays mounted, so the watch must observe `childList` and `characterData`, as `watchForEnd` does; the `ownServer` fixture disposes again after the test; run with `--scope created --repeat 3` |
| Accessibility (WCAG 2.2 AA) | Required | AC-6, at E2E level: the specs that use the helper still pass with unchanged strictness. Watch out: phone and big-screen states count every violation, the others only serious and critical ones; keep the dialog check of `editor-journeys.spec.ts` in each theme |
| Keyboard and responsive | Not Applicable | No UI or layout changes; the existing keyboard and 320 px tests stay as they are |
| Translations / i18n | Not Applicable | No user-facing text changes |
| Role-Based / Authorization | Not Applicable | No protected resource changes; the existing journeys use a signed-in host and participants without an account |
| Security (OWASP) | Not Applicable | No production input or endpoint changes; the restart server stays on `127.0.0.1` with a temporary data folder |

Neither AC-4 scenario needs a new test: code review verifies the time limit, and the existing assertions, which stay unchanged, cover the layout regression.

## Assumptions

- ASSUMPTION-1 (AC-1, "a phone"): one of the two phones in the existing journey is enough.
- ASSUMPTION-2 (AC-2, "brief drop"): a drop is one the page itself notices. The app sets "Reconnecting..." on every disconnect and clears it only on a new `state`, after a retry delay, so a page observer sees it. `watchForEnd` in `live-restart.spec.ts` is the existing pattern.
- ASSUMPTION-3 (AC-2, "would catch"): this is proven by a test that causes a drop, not only by review.
- ASSUMPTION-4 (AC-4, "raised"): 90 seconds, through `test.slow()`, as the other live specs do. A higher limit is allowed.
- ASSUMPTION-5 (AC-5): the blocker's listen step may move to a small helper so that its failure can be tested.
- ASSUMPTION-6 (AC-6, "the theme and axe check"): this means the light and dark system-theme loop. Specs that use a saved theme (`THEME_STATES`, `applyThemeState`, `switchThemeState`) check another behaviour, already share `blockingAxeRules`, and stay as they are.
- ASSUMPTION-7 (AC-6): `editor-journeys.spec.ts` is included although it is not a live spec, because it holds the same loop.

## Open Questions

None.

## Discovered Requirements

None.
