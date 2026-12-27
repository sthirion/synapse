# Story Plan: 99 — Resolve the moderate Dependabot alert

## Branch

`feature/99-esbuild-override-dependabot`

## Role

--auto

## Set-aside changes

none

## Context

`.github/memorybank/stories/99/context.md` — story text, comments, and related work items (snapshot; do not edit). Refined AC live in `requirements.md`, not there.

## Scope

Chore / Config: root `package.json`, `package-lock.json`, `.github/dependabot.yml`. No source files.

## Summary

An override moves the `esbuild` under `@esbuild-kit/core-utils` to a patched version, and Dependabot no longer ignores `esbuild`.

## Acceptance Criteria

1. AC-001: patched esbuild in the dependency tree
2. AC-002: migration generation and CI still work
3. AC-003: Dependabot configuration matches the new state
4. AC-004: alert closed with the reason

## Assumptions

- The path today is `drizzle-kit@0.31.11` > `@esbuild-kit/esm-loader@2.6.5` > `@esbuild-kit/core-utils@3.3.2` > `esbuild@0.18.20`.
- AC-004's alert state can be checked only after the merge. A dismissal needs Sven's explicit approval.

## Implementation Notes

- Add a root `overrides` entry limited to the `esbuild` of `@esbuild-kit/core-utils`; regenerate the lockfile.

## Test Strategy

- No new tests. Verify with `npm ci`, `npm audit`, `npm run db:generate -w apps/server`, build and CI.

## Requirements (from phase 1)

- AC-001 patched esbuild; AC-002 migrations and CI work; AC-003 Dependabot config; AC-004 alert closed with reason
- Test Awareness Matrix: existing CI suites as regression, no new tests
- Tracker update: Not needed

## Agent Sequence

1. `@requirements` (Approved AC mode), gate `@requirements-review`
2. `general-purpose` (chore)
3. `@pr-create`, CI, merge

## Status

[x] Branch created
[x] Requirements clear
[x] Tracker story updated (or confirmed not needed)
[x] Implementation complete (app code + unit tests)
[x] Code reviewed (app code)
[ ] PR ready

## Review Gate Status

| Phase | Attempt | Rating | Verdict | Reviewer | Notes |
| ----- | ------- | ------ | ------- | -------- | ----- |
| requirements | 1 | 5 | APPROVE | @requirements-review | |
| implementation | 1 | - | N/A (chore) | - | No code review or tests for a chore; verified by npm ci, audit, db:generate, build, lint |
