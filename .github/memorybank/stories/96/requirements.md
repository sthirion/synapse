# Requirements: 96 — Editor keyboard drag test is flaky

Type: frontend, test only. Tracker verdict: **Needed** (the story has no acceptance criteria).

## Cause

Established from the trace of the failed run (CI run 51689266726, attempt 1, 2026-12-24, artifact
`e2e-report`, which expires on 2026-12-31). The test picks up a second slide while the first one is still
in its drop animation. The drag library ignores that key press, and the check meant to confirm the pick-up
passes on the wrong element.

| Trace time (ms) | Event |
| --------------- | ----- |
| 87178 | Space drops slide 3. The library starts its drop animation (default 250 ms). |
| 87191 onwards | Snapshots show the entry with `data-dnd-dragging` and `data-dnd-dropping`. |
| 87235 | Enter on "Move slide 1 down"; the server answers within 16 ms. |
| 87407 | Space on "Reorder slide 1", 229 ms after the drop. |
| 87411 | `toHaveCSS('position', 'fixed')` passes on the first attempt. |
| 87414 | Arrow Down. The snapshot still shows `data-dnd-dropping`. |
| 87417 to 92418 | The announcement never comes; the assertion fails after 5 s. |

Supporting evidence:

- At the failure the drag live region still says "Slide 3 dropped." The pick-up of slide 1 was never
  announced, so the second drag never started. A longer time limit would not have helped.
- `KeyboardSensor.handleSourceKeyDown` in `node_modules/@dnd-kit/dom/index.js` returns early when
  `dragOperation.status` is not idle. The status becomes idle only after the drop animation
  (`DEFAULT_DURATION = 250`).
- `dragged()` in `e2e/editor-keyboard.spec.ts` matches `[data-dnd-dragging]`, which the library keeps on
  the entry until the drop animation ends. The check on line 117 therefore cannot tell a new drag from
  the old drop.
- `e2e/editor.spec.ts` has the same drop and second pick-up, but waits for `dragged(page)` to have count 0
  after the drop (line 109). `editor-keyboard.spec.ts` lacks that wait. No other spec picks up a second
  slide after a drop.

The test normally passes because its steps between the drop and the second pick-up take longer than
250 ms. A fast run fails, so the server change in #87 is unrelated.

## Requirements

```text
REQ-EDITOR-001: The keyboard editor E2E test shall start a new drag only after the previous drop has ended.
- Precondition: a slide was dropped with the keyboard
- Actor: the E2E test, acting as a signed-in host with edit rights
- Priority: Must
- Tracker Story: 96
```

## Acceptance Criteria

```text
AC-001: Given the test "a host adds, types, reorders, moves and deletes slides" has dropped slide 3 with
Space, when the PUT order response has been checked (line 96), then the test's next step waits until no
slide entry is marked as dragged (no element matches [data-dnd-dragging]), before the slide order,
announcement and focus checks (lines 97 to 99).
- Negative: Given the drop animation never ends, when the test waits, then it fails at that wait, before
  the order and focus checks and the Move button step, and not at a later announcement.

AC-002: Given the drop animation is temporarily slowed to 1500 ms (longer than the test's steps between
the drop and the second pick-up, and well below the 5 s assertion limit) and the app is rebuilt, when the
test runs with the fix, then "Slide 1 is over position 2 of 3." is announced after
Space and Arrow Down and the test passes.
- Negative: Given the same slowed animation and the test without the fix, when it runs, then it fails on
  the announcement "Slide 1 is over position 2 of 3.".

AC-003: Given the fix is in place, when the changed spec is run with
"node .github/scripts/test/test.mjs e2e --scope created --repeat 3", then every run passes.
- Negative: Given the change, when it is reviewed, then it contains no raised time limit, no retry, no
  fixed sleep, and no removed or weakened assertion.
```

## BDD Scenarios

```gherkin
Feature: Reliable keyboard drag test in the slide editor

  Scenario: The second drag starts after the first drop has ended
    Given a signed-in host has the slides "Alpha", "Bravo" and "Charlie"
    And the host has dropped slide 3 at position 1 with the keyboard
    And the server has confirmed the new order
    When no slide entry is marked as dragged any more
    And the slide order, announcement and focus are checked
    And the host moves slide 1 down with its Move button
    And the host presses Space on "Reorder slide 1" and then Arrow Down
    Then "Slide 1 is over position 2 of 3." is announced

  Scenario: A slow drop animation does not break the test
    Given the drop animation is slowed to 1500 ms and the app is rebuilt
    When the test runs with the fix
    Then the test passes

  Scenario: The original failure is reproduced without the fix
    Given the drop animation is slowed to 1500 ms and the app is rebuilt
    When the test runs without the fix
    Then it fails on "Slide 1 is over position 2 of 3."

  Scenario: A drop that never ends is reported where it happens
    Given the dropped slide entry stays marked as dragged
    When the test waits for the drop to end
    Then the test fails at that wait

  Scenario: The fix does not hide the problem
    Given the change is ready for review
    When the reviewer reads the diff
    Then it has no raised time limit, retry, fixed sleep or weakened assertion
```

## Test Awareness Matrix

| Category | Applicable? | Notes / What to Test |
| -------- | ----------- | -------------------- |
| **Unit Tests (Backend)** | Not Applicable | No server change. |
| **Unit Tests (Frontend)** | Not Applicable | No application change. `EditorPage.test.tsx` already covers the drag announcements. |
| **API Integration Tests** | Not Applicable | No API change. |
| **E2E / Playwright Tests** | Required | What: the changed test in `e2e/editor-keyboard.spec.ts`, repeated 3 times. Why: AC-001, AC-003. Watch out for: wait directly after the PUT response check (line 96), before the order and focus checks. The library restores focus one frame after its cleanup (`dom/index.js` line 942), so a wait placed just before `walkTo` "Move slide 1 down" (line 103) could let that focus call interrupt the walk; `[data-dnd-dragging]` also matches an entry that is still dropping. |
| **E2E proof of cause** | Recommended | What: a temporary, uncommitted slowdown, run without and with the fix: `dropAnimation: { duration: 1500 }` in the branch without reduced motion at `apps/web/src/components/editor/SlideList.tsx` line 239, then `npm run build`, because E2E runs the built app. Why: AC-002. Watch out for: stay well below the 5 s assertion limit, or the fixed test fails too; edit the slowdown back and rebuild before the AC-003 run and the commit; repeated passes alone prove little, because the failure was seen once. |
| **Accessibility (WCAG 2.1 AA)** | Recommended | What: keep the existing keyboard-only steps, focus checks and live-region assertions. Why: AC-003. Watch out for: do not replace a key press with a click. |
| **Translations / i18n** | Not Applicable | No text changes. |
| **Role-Based / Authorization** | Not Applicable | No permission changes; the test signs in as the workspace owner. |
| **Security (OWASP)** | Not Applicable | No input, endpoint or dependency changes. |

Input validation, API contracts and null or empty display rules do not apply: no application code changes.

## Assumptions

- **ASSUMPTION-1** (where to fix): the test is wrong, not the application. The failing run pressed Space
  229 ms after the drop, with a Move and seven Shift+Tab presses in between, which a person cannot do.
- **ASSUMPTION-2** (library behaviour): ignoring a pick-up during the drop animation is the drag library's
  design and stays as it is, as does the 250 ms animation.
- **ASSUMPTION-3** (proof): the slowdown in AC-002 is a one-off check during implementation, reported in
  the pull request, not a permanent test.
- **ASSUMPTION-4** (scope): only `e2e/editor-keyboard.spec.ts` changes in the
  commit; the slowdown in `SlideList.tsx` is reverted.

## Open Questions

None.

## Discovered Requirements

- Optional, not planned: a host who drops a slide and presses Space again within 250 ms gets no pick-up
  and no announcement. This follows from the library code and was not tested by hand.
