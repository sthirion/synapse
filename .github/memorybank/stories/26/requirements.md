# Requirements: 26 — Slide registry, content slide type and presentation tables

- **Story**: [#26](https://github.com/sthirion/synapse/issues/26)
- **Mode**: Approved AC (copied verbatim from `context.md`; tracker marker `ac-sha256=3ac87d5e…`)
- **Scope**: Backend (`packages/shared` contract, `apps/server` registry instance, Drizzle tables and migration). No routes, no frontend.
- **Feature specs**: `.github/memorybank/features/presentation-editor-and-library/` (design.md 1.1)
- **Tracker verdict**: Not needed

## Scope Boundaries

- **Predecessors** (closed): #1 (foundation registry `parseConfig`, `ApiError`), #19 (workspaces tables, migration `0002_workspaces`).
- **Out of scope** (successors): repositories, services and routes (#27 library API, #28 slide editing and `snapshot()`, #29 image pipeline and the `ErrorStatus` 415/428 additions, #30 copy), the row-to-slide mapper and the `image_alt_required` rule (#27/#28), web editor (#31, #32), E2E (#33), live contract (#34).
- **No authorization surface**: this story adds no route. The `content.edit` / `workspace.view` guards belong to #27 to #30.

## Requirements

- **REQ-SLIDES-001**: The shared package shall define slide types with a draft schema, a ready schema, a default config, an optional config migration and an optional response schema, and a registry that validates definitions at creation. Actor: developer code (server, web). Priority: Must. Story: #26. AC-1, AC-9.
- **REQ-SLIDES-002**: The registry shall parse a stored or submitted config (`parseDraft`) into a draft value plus readiness and machine-readable issues, migrating older config versions. Actor: server services (#27, #28). Priority: Must. AC-2, AC-3.
- **REQ-SLIDES-003**: The registry shall validate audience response payloads per type, refusing types without responses. Priority: Must. AC-4.
- **REQ-SLIDES-004**: The shared package shall ship the `content` slide type with code-point limits, text cleaning and a readiness rule, and the server shall build its registry from the built-in list. Priority: Must. AC-5 to AC-8.
- **REQ-PRES-001**: The shared package shall export presentation, slide and image request/response schemas, `ConfigIssue`, `versionConflictMeta`, the `imageUrl` helper, the new error codes and the limit constants. Priority: Must. AC-9 to AC-14.
- **REQ-PRES-002**: The server database shall hold `presentations`, `slides` and `images` tables created by a generated migration, with cascade and set-null foreign keys. Priority: Must. AC-15, AC-16.

## Acceptance Criteria (approved, verbatim)

**AC-1: Slide type definition and registry creation**

- Given `SlideTypeDefinition` in `packages/shared/src/slides/registry.ts`, when a type is defined with `defineSlideType`, then it has `type`, `configVersion` (positive integer), `draftConfig`, `config`, `defaultConfig()`, an optional `migrateConfig(fromVersion, config)` and `response` (a schema, or `null` for types without audience answers); `parseConfig` and the foundation's single-schema definition are gone.
- Negative: given two definitions with the same `type`, when `createSlideRegistry` runs, then it throws an error naming the type.
- Negative: given a definition whose `configVersion` is not a positive integer, or whose `defaultConfig()` fails its own `draftConfig`, when `createSlideRegistry` runs, then it throws an error naming the type.
- Given a registry, when `types()` and `get(type)` are called, then they list the types in registration order and return the definition, or `undefined` for an unknown type.

**AC-2: `parseDraft`**

- Given a registered type and a config at its current `configVersion`, when `parseDraft(type, version, config)` runs, then it returns `{ config, configVersion, ready, issues }`, where `config` is the draft-parsed value, `ready` is `true` exactly when that value also passes the type's `config` schema, and `issues` is an empty array when ready and lists at least one `ConfigIssue` when not.
- Negative: given an unknown type, when `parseDraft` runs, then it throws `UnknownSlideTypeError` (exported by `@synapse/shared`) naming the type.
- Negative: given a config that fails the draft schema (wrong shape, over a maximum length, unknown key, `null`), when `parseDraft` runs, then it throws a `ZodError` whose issue paths name the failing fields.
- Given any `issues` entry, when it is read, then it holds only `path` and a stable machine-readable `code`, never the config's text.

**AC-3: Config migration**

- Given a type with `configVersion: 2` and `migrateConfig`, when `parseDraft` gets a version 1 config, then `migrateConfig(1, config)` is called once, its result is parsed by the draft schema, and the result has `configVersion: 2`.
- Given a config already at the current version, when `parseDraft` runs, then `migrateConfig` is not called.
- Negative: given a stored version greater than the type's `configVersion`, or an older version for a type without `migrateConfig`, when `parseDraft` runs, then it throws an error naming the type and versions.
- Negative: given `migrateConfig` returns a value that fails the draft schema, when `parseDraft` runs, then it throws a `ZodError`.

**AC-4: `parseResponse`**

- Given a type with a `response` schema, when `parseResponse` gets a valid payload, then it returns the parsed value; an invalid payload throws a `ZodError`.
- Negative: given a type whose `response` is `null` (such as `content`) or an unknown type, when `parseResponse` runs, then it throws an error naming the type.

**AC-5: `content` slide type definition**

- Given `packages/shared/src/slides/content.ts`, when it is imported, then the type is `content`, `configVersion: 1`, `response: null`, and `defaultConfig()` returns `{ title: '', body: '' }`.
- Given `@synapse/shared`, when it is imported, then it exports the list of built-in slide types (`slideTypeDefinitions`, holding `content` only), and `apps/server/src/slides/registry.ts` exports the server registry built from that list, whose `types()` is `['content']`.
- Negative: given the server registry, when `parseDraft` gets a type that is not built in (for example `quiz-choice`), then it throws `UnknownSlideTypeError`.

**AC-6: `content` readiness**

- Given `{ title: '', body: '' }` (or `{}`, which defaults both fields to `''`), when `parseDraft('content', 1, …)` runs, then it succeeds with `ready: false` and the single issue `{ path: 'title', code: 'title_or_body_required' }`.
- Given a non-empty title with an empty body, or an empty title with a non-empty body, when `parseDraft` runs, then `ready` is `true` and `issues` is `[]`.
- Given a title and body made only of spaces and line breaks, when `parseDraft` runs, then `ready` is `false` with the same issue.

**AC-7: `content` field limits**

- Given a title of 150 code points and a body of 1,000 code points, when `parseDraft` runs, then it succeeds; a title of 151 or a body of 1,001 throws a `ZodError` naming `title` or `body`.
- Given a title of 150 emoji (each one code point, two UTF-16 units), when `parseDraft` runs, then it succeeds.
- Negative: given a non-string `title` or `body`, or an unknown key, when `parseDraft` runs, then it throws a `ZodError`.

**AC-8: `content` text cleaning**

- Given a title or body with control characters (`\p{Cc}`, for example U+0000, U+0007, tab), when `parseDraft` runs, then they are removed; `\n` is kept, and `\r\n` and a lone `\r` become `\n`.
- Given a value that exceeds the limit only before cleaning, when `parseDraft` runs, then it succeeds (lengths are counted after cleaning).
- Given leading or trailing spaces, when `parseDraft` runs, then they are kept as typed (readiness ignores them, AC-6; the live engine trims for display).

**AC-9: Foundation fixture and tests**

- Given the foundation's `fixture` slide type in `registry.test.ts`, when it is rewritten to the new definition (with `draftConfig`, `config`, `defaultConfig` and a `response`), then its duplicate-type, lookup, `parseResponse` and package-entry tests pass, and the former `parseConfig` tests are replaced by `parseDraft` tests.
- Given `packages/shared/src/index.ts`, when the package is imported by name, then it exports the registry functions and types, `UnknownSlideTypeError`, the `content` type, `slideTypeDefinitions`, the `imageUrl` helper, every schema of AC-10 to AC-13 and the limit constants of AC-14.

**AC-10: Presentation title**

- Given `presentationTitleSchema`, when it parses a value, then the value is trimmed and must be 1 to 120 code points with no control characters.
- Negative: given `''`, only spaces, 121 code points or a value with a control character, when it parses, then it fails; 1 and 120 code points pass.

**AC-11: Request schemas** (in `packages/shared/src/presentations/`)

- Given any request body schema below, when the body has an unknown key, then parsing fails.
- `createPresentationRequest`: `{ title? }` (title per AC-10).
- `renamePresentationRequest`: `{ title }`.
- `listPresentationsQuery`: `archived` (`'true'` or `'false'`, default `false`), `q` (trimmed, up to 120 code points, optional; a `q` that is empty after trimming parses as absent, so the list is not filtered), `sort` (`updated` default, `created`, `title`), `cursor` (opaque string up to 200 characters, optional); an unknown parameter fails.
- `addSlideRequest`: `{ type, position? }`; `type` is a non-empty string up to 50 characters (an unknown type is refused later by the registry, not by this schema); `position` an integer from 0 to 99.
- `updateSlideRequest`: at least one of `config` (any JSON value, validated by `parseDraft`), `notes` (up to 2,000 code points, cleaned exactly as in AC-8: control characters removed, `\n` kept, `\r\n` and `\r` become `\n`, length counted after cleaning, whitespace kept as typed), `imageId` (UUID or `null`), `imageAlt` (trimmed, up to 250 code points, no control characters), `imageDecorative` (boolean); `{}` fails.
- `reorderSlidesRequest`: `{ slideIds }`, 1 to 100 UUIDs, no repeated id.
- `copyPresentationRequest`: `{ targetWorkspaceId }` (UUID).
- Negative: given a value one past each limit above, or a wrong type, when it parses, then it fails.

**AC-12: Response schemas** (strict, UUID ids, ISO timestamps)

- `presentationSummary`: `id`, `title`, `slideCount` (0 to 100), `version` (integer of at least 1), `createdAt`, `updatedAt`, `updatedBy` (`{ id, displayName }` or `null`), `archivedAt` (timestamp or `null`).
- `slide`: `id`, `position` (integer of at least 0), `type`, `configVersion`, `config` (object), `ready`, `issues` (`ConfigIssue[]`), `notes`, `image` (`{ id, url, width, height, alt, decorative }` or `null`).
- Image `url` (in `slide.image` and `imageUploadResponse`): a same-origin relative path, exactly `/api/workspaces/<workspaceId>/images/<imageId>` with both ids as UUIDs; the schema checks that pattern (not `z.url()`), and a shared `imageUrl(workspaceId, imageId)` helper builds it for #28, #29 and #30. Negative: an absolute URL or another path fails.
- `presentationDetail`: summary plus `slides` (`slide[]`).
- Envelopes: `presentationListResponse` `{ presentations, nextCursor (string or null) }`, `presentationDetailResponse` `{ presentation: Detail }`, `presentationSummaryResponse` `{ presentation: Summary }`, `slideMutationResponse` `{ slide, version }`, `versionResponse` `{ version }`, `copyPresentationResponse` `{ presentation: Summary, workspaceId }`, `imageUploadResponse` `{ image: { id, url, width, height } }`.
- Given the design.md examples (summary and slide), when they are parsed, then they pass; with an extra key, they fail.

**AC-13: Errors and issues**

- Given `ConfigIssue`, when it parses, then it is `{ path: string, code: string }` (strict).
- Negative: given a `ConfigIssue` with an extra key (for example `message`), or an empty `code`, when it parses, then it fails.
- Given an `ApiError` detail with `meta` (an object of string keys), when `ApiError` parses it, then `meta` is kept; a detail without `meta` still parses.
- Given `versionConflictMeta`, when it parses, then it is `{ currentVersion (integer of at least 1), updatedBy (display name or null), updatedAt (ISO timestamp) }`.
- Given `ApiErrorCode`, when it is read, then it holds every existing code plus `presentation_not_found`, `slide_not_found`, `image_not_found`, `version_required`, `version_conflict`, `unknown_slide_type`, `slide_limit_reached`, `presentation_limit_reached`, `not_archived`, `unsupported_image` and `storage_quota_exceeded` (`payload_too_large` and `rate_limited` exist already).

**AC-14: Limit constants**

- Given `@synapse/shared`, when it is imported, then it exports: `PRESENTATION_TITLE_MAX_LENGTH` 120, `CONTENT_TITLE_MAX_LENGTH` 150, `CONTENT_BODY_MAX_LENGTH` 1,000, `SLIDE_NOTES_MAX_LENGTH` 2,000, `IMAGE_ALT_MAX_LENGTH` 250, `MAX_SLIDES_PER_PRESENTATION` 100, `MAX_PRESENTATIONS_PER_WORKSPACE` 1,000, `LIBRARY_PAGE_SIZE` 50, `IMAGE_MAX_BYTES` 5,242,880 (5 MiB), `WORKSPACE_IMAGE_QUOTA_BYTES` 209,715,200 (200 MiB), `IMAGE_MAX_DIMENSION` 1,920 and `ACCEPTED_IMAGE_TYPES` (`image/jpeg`, `image/png`, `image/webp`); the schemas of AC-6 to AC-12 use these constants, not literals.

**AC-15: Tables and migration**

- Given `apps/server/src/db/schema.ts`, when it is read, then it defines, with the existing conventions (text UUID ids, integer `timestamp_ms` times, JSON as `text({ mode: 'json' })`):
  - `presentations`: `id`, `workspace_id` (not null, FK cascade), `title`, `title_search`, `settings` (JSON, not null, default `{}`), `version` (not null, default 1), `created_by` and `updated_by` (FK users, set null), `created_at`, `updated_at`, `archived_at` (nullable); index (`workspace_id`, `archived_at`, `updated_at`).
  - `slides`: `id`, `presentation_id` (not null, FK cascade), `position`, `type`, `config` (JSON), `config_version`, `ready` (boolean), `notes` (default `''`), `image_id` (FK images, set null), `image_alt` (default `''`), `image_decorative` (boolean, default false), `created_at`, `updated_at`; index (`presentation_id`, `position`), not unique; index on `image_id`.
  - `images`: `id`, `workspace_id` (not null, FK cascade), `sha256`, `width`, `height`, `bytes`, `created_by` (FK users, set null), `created_at`; unique (`workspace_id`, `sha256`); index on `workspace_id`.
  - No `theme_id` column.
- Given an empty database, when the shipped migrations run, then the three tables and their indexes exist, and `migrate.test.ts` lists them in `SHIPPED_TABLES`.
- Given a database migrated to `0002_workspaces` with a user and a workspace, when the new migration runs, then it applies and the existing rows are unchanged.
- Given the migration, when it is reviewed, then it was generated by `npm run db:generate -w apps/server` from `schema.ts` (journal and snapshot updated), and running that command again creates no new migration. This is a manual review item (`@code-review`): no lint or CI step runs drizzle-kit today, and it is not part of the Required matrix rows.

**AC-16: Referential behaviour**

- Given a workspace with a presentation, its slides and an image, when the workspace row is deleted, then its presentations, slides and image rows are gone and other workspaces' rows remain.
- Given a presentation with slides, when the presentation row is deleted, then its slides are gone.
- Given a slide that uses an image, when the image row is deleted, then `slides.image_id` is `null` and the slide remains.
- Given a user who created and last updated a presentation and uploaded an image, when the user row is deleted, then `created_by` and `updated_by` are `null` and the rows remain.
- Negative: given a slide whose `presentation_id` or an image whose `workspace_id` does not exist, when it is inserted, then the insert fails with a foreign-key error.

### Notes on the approved AC

- AC-14 and AC-15 have no explicit negative bullet. The BDD scenarios below add the derived negatives (a wrong constant value fails the export test; inserting a `slides` row without `presentation_id` or a duplicate (`workspace_id`, `sha256`) image fails) without changing the AC.
- The actor in every AC is developer code (the shared package consumers and the server). There is no end-user actor and no route in this story.

## Contract Examples

`parseDraft` result for the default `content` config:

```json
{
  "config": { "title": "", "body": "" },
  "configVersion": 1,
  "ready": false,
  "issues": [{ "path": "title", "code": "title_or_body_required" }]
}
```

`ApiError` with `version_conflict` detail (shape only; emitted by #27/#28):

```json
{
  "error": {
    "code": "version_conflict",
    "message": "The presentation was changed by someone else.",
    "details": [
      {
        "path": "version",
        "message": "conflict",
        "meta": { "currentVersion": 43, "updatedBy": "Ada", "updatedAt": "2026-12-19T10:42:00.000Z" }
      }
    ]
  }
}
```

Summary and slide examples: design.md, **API Contracts** (used verbatim as AC-12 fixtures, with real UUIDs substituted for the elided ids).

## BDD Scenarios

```gherkin
Feature: Slide type registry

  Scenario: A definition exposes the draft-and-ready contract
    Given a slide type defined with defineSlideType with draftConfig, config, defaultConfig and response
    When the registry is created from it
    Then types() lists it and get(type) returns the same definition
    And the registry has no parseConfig member

  Scenario: Types are listed in registration order
    Given definitions "b-type" then "a-type"
    When createSlideRegistry runs
    Then types() is ["b-type", "a-type"]

  Scenario: Unknown type lookup returns undefined
    Given a registry with "fixture"
    When get("unknown") is called
    Then it returns undefined

  Scenario: Duplicate type is refused
    Given two definitions with type "fixture"
    When createSlideRegistry runs
    Then it throws an error whose message contains "fixture"

  Scenario Outline: Invalid configVersion is refused
    Given a definition "fixture" with configVersion <version>
    When createSlideRegistry runs
    Then it throws an error whose message contains "fixture"

    Examples:
      | version |
      | 0       |
      | -1      |
      | 1.5     |

  Scenario: Default config that fails its own draft schema is refused
    Given a definition "fixture" whose defaultConfig() returns a value its draftConfig rejects
    When createSlideRegistry runs
    Then it throws an error whose message contains "fixture"

  Scenario: parseDraft returns ready with no issues for a complete config
    Given a registered type at configVersion 1
    When parseDraft(type, 1, a config passing both draftConfig and config) runs
    Then the result is { config, configVersion: 1, ready: true, issues: [] }

  Scenario: parseDraft returns not ready with issues for an incomplete draft
    Given a registered type at configVersion 1
    When parseDraft(type, 1, a config passing draftConfig but failing config) runs
    Then ready is false
    And issues holds at least one entry with only the keys path and code
    And no issue value contains the config's text

  Scenario: parseDraft refuses an unknown type
    When parseDraft("missing-type", 1, {}) runs
    Then it throws UnknownSlideTypeError whose message contains "missing-type"

  Scenario Outline: parseDraft refuses a config that fails the draft schema
    Given a registered type "fixture"
    When parseDraft("fixture", 1, <config>) runs
    Then it throws a ZodError whose issue paths name <field>

    Examples:
      | config               | field        |
      | { label: 1 }         | label        |
      | { label: "x", z: 1 } | unknown key  |
      | null                 | root         |
      | label over the max   | label        |

  Scenario: An older config is migrated once
    Given a type with configVersion 2 and a migrateConfig spy
    When parseDraft(type, 1, config) runs
    Then migrateConfig is called once with (1, config)
    And its result is parsed by draftConfig
    And the result has configVersion 2

  Scenario: A current config is not migrated
    Given a type with configVersion 2 and a migrateConfig spy
    When parseDraft(type, 2, config) runs
    Then migrateConfig is not called

  Scenario: A future config version is refused
    Given a type "fixture" with configVersion 2
    When parseDraft("fixture", 3, config) runs
    Then it throws an error whose message names "fixture", 3 and 2

  Scenario: An older version without migrateConfig is refused
    Given a type "fixture" with configVersion 2 and no migrateConfig
    When parseDraft("fixture", 1, config) runs
    Then it throws an error whose message names "fixture", 1 and 2

  Scenario: A migration result that fails the draft schema is refused
    Given a type whose migrateConfig returns an invalid draft
    When parseDraft(type, 1, config) runs
    Then it throws a ZodError

  Scenario: parseResponse returns a valid payload and refuses an invalid one
    Given a type with a response schema { choice: integer }
    When parseResponse gets { choice: 2 }
    Then it returns { choice: 2 }
    And parseResponse with { choice: "one" } throws a ZodError

  Scenario Outline: parseResponse refuses types without responses
    When parseResponse(<type>, {}) runs
    Then it throws an error whose message contains <type>

    Examples:
      | type           |
      | "content"      |
      | "missing-type" |
```

```gherkin
Feature: Content slide type

  Scenario: The content definition
    When content.ts is imported
    Then type is "content", configVersion is 1, response is null
    And defaultConfig() returns { title: "", body: "" }

  Scenario: The server registry holds content only
    When apps/server/src/slides/registry.ts is imported
    Then its registry types() is ["content"]
    And @synapse/shared slideTypeDefinitions holds only the content definition

  Scenario: The server registry refuses a type that is not built in
    When the server registry parseDraft("quiz-choice", 1, {}) runs
    Then it throws UnknownSlideTypeError

  Scenario Outline: Empty content is a draft, not ready
    When parseDraft("content", 1, <config>) runs
    Then ready is false
    And issues is exactly [{ path: "title", code: "title_or_body_required" }]

    Examples:
      | config                              |
      | { title: "", body: "" }             |
      | {}                                  |
      | { title: "  \n ", body: " \r\n  " } |

  Scenario Outline: Either field makes content ready
    When parseDraft("content", 1, <config>) runs
    Then ready is true and issues is []

    Examples:
      | config                      |
      | { title: "Hi", body: "" }   |
      | { title: "", body: "Text" } |

  Scenario: Limits are counted in code points
    When parseDraft runs with a 150 code point title and a 1,000 code point body
    Then it succeeds
    And a title of 150 emoji (300 UTF-16 units) also succeeds

  Scenario Outline: Over the limit is refused
    When parseDraft runs with <field> of <length> code points
    Then it throws a ZodError naming <field>

    Examples:
      | field | length |
      | title | 151    |
      | body  | 1001   |

  Scenario Outline: Wrong types and unknown keys are refused
    When parseDraft("content", 1, <config>) runs
    Then it throws a ZodError

    Examples:
      | config                          |
      | { title: 1 }                    |
      | { body: null }                  |
      | { title: "", body: "", x: 1 }   |

  Scenario: Control characters are removed and line breaks normalised
    When parseDraft runs with title "A\u0000B\u0007\tC" and body "a\r\nb\rc\nd"
    Then the title is "ABC" and the body is "a\nb\nc\nd"

  Scenario: Length is counted after cleaning
    When parseDraft runs with a title of 150 letters plus 10 U+0000 characters
    Then it succeeds with a title of 150 code points

  Scenario: Surrounding spaces are kept
    When parseDraft runs with title "  Hi  "
    Then the parsed title is "  Hi  " and ready is true
```

```gherkin
Feature: Presentation contract schemas

  Scenario Outline: Presentation title bounds
    When presentationTitleSchema parses <value>
    Then the result is <outcome>

    Examples:
      | value                 | outcome          |
      | "  Quiz  "            | "Quiz"           |
      | 1 code point          | passes           |
      | 120 code points       | passes           |
      | ""                    | fails            |
      | "   "                 | fails            |
      | 121 code points       | fails            |
      | "A\u0007B"            | fails            |

  Scenario: Request bodies refuse unknown keys
    When each request body schema parses a valid body plus an extra key
    Then each parse fails

  Scenario: The list query applies defaults and treats a blank q as absent
    When listPresentationsQuery parses { q: "   " }
    Then archived is false, sort is "updated", and q is absent

  Scenario Outline: The list query refuses invalid values
    When listPresentationsQuery parses <query>
    Then it fails

    Examples:
      | query                       |
      | { archived: "yes" }         |
      | { sort: "name" }            |
      | { q: 121 code points }      |
      | { cursor: 201 characters }  |
      | { page: "2" }               |

  Scenario Outline: Slide request bounds
    When <schema> parses <body>
    Then it <outcome>

    Examples:
      | schema               | body                                   | outcome |
      | addSlideRequest      | { type: "content", position: 99 }      | passes  |
      | addSlideRequest      | { type: "content", position: 100 }     | fails   |
      | addSlideRequest      | { type: "" }                           | fails   |
      | addSlideRequest      | { type: 51 characters }                | fails   |
      | updateSlideRequest   | {}                                     | fails   |
      | updateSlideRequest   | { notes: 2,000 code points }           | passes  |
      | updateSlideRequest   | { notes: 2,001 code points }           | fails   |
      | updateSlideRequest   | { imageId: null }                      | passes  |
      | updateSlideRequest   | { imageId: "not-a-uuid" }              | fails   |
      | updateSlideRequest   | { imageAlt: 251 code points }          | fails   |
      | updateSlideRequest   | { imageDecorative: "true" }            | fails   |
      | reorderSlidesRequest | { slideIds: [] }                       | fails   |
      | reorderSlidesRequest | { slideIds: 101 UUIDs }                | fails   |
      | reorderSlidesRequest | { slideIds: [id, id] }                 | fails   |
      | copyPresentationRequest | { targetWorkspaceId: "x" }          | fails   |

  Scenario: Notes are cleaned like content text
    When updateSlideRequest parses { notes: " a\r\nb\u0000 " }
    Then notes is " a\nb "

  Scenario: The design examples parse, and fail with an extra key
    When presentationSummary and slide parse the design.md examples with UUID ids
    Then both pass
    And each fails with an extra key

  Scenario Outline: Image url must be the same-origin image path
    When the slide image url is <url>
    Then parsing <outcome>

    Examples:
      | url                                                   | outcome |
      | imageUrl(workspaceId, imageId)                        | passes  |
      | "https://evil.example/api/workspaces/<ws>/images/<i>" | fails   |
      | "/api/workspaces/<ws>/files/<i>"                      | fails   |
      | "/api/workspaces/not-a-uuid/images/<i>"               | fails   |

  Scenario Outline: ConfigIssue is strict
    When ConfigIssue parses <value>
    Then it <outcome>

    Examples:
      | value                                       | outcome |
      | { path: "title", code: "x" }                | passes  |
      | { path: "title", code: "x", message: "m" }  | fails   |
      | { path: "title", code: "" }                 | fails   |

  Scenario: ApiError keeps detail meta
    When ApiError parses a detail with meta { currentVersion: 2 }
    Then meta is kept
    And a detail without meta still parses

  Scenario Outline: versionConflictMeta bounds
    When versionConflictMeta parses <value>
    Then it <outcome>

    Examples:
      | value                                                         | outcome |
      | { currentVersion: 1, updatedBy: null, updatedAt: ISO }        | passes  |
      | { currentVersion: 0, updatedBy: "Ada", updatedAt: ISO }       | fails   |
      | { currentVersion: 2, updatedBy: "Ada", updatedAt: "today" }   | fails   |

  Scenario: ApiErrorCode holds every old and new code
    When ApiErrorCode.options is read
    Then it contains every pre-existing code and the 11 new codes

  Scenario: The package exports the limit constants with their values
    When @synapse/shared is imported by name
    Then each constant of AC-14 has its stated value
    And ACCEPTED_IMAGE_TYPES equals ["image/jpeg", "image/png", "image/webp"]
```

```gherkin
Feature: Presentation tables and migration

  Scenario: Fresh migration creates the three tables and indexes
    Given an empty database
    When the shipped migrations run
    Then presentations, slides and images exist with the columns, nullability and defaults of AC-15
    And the indexes of AC-15 exist, the images (workspace_id, sha256) index is unique and the slides (presentation_id, position) index is not
    And no table has a theme_id column

  Scenario: Upgrade from 0002_workspaces keeps existing rows
    Given a database migrated with only the first three journal entries, holding a user and a workspace
    When the full shipped migrations run
    Then the new migration is recorded
    And the user and workspace rows are unchanged

  Scenario: Duplicate image hash in one workspace is refused
    Given an image with sha256 "h" in workspace A
    When a second image with sha256 "h" is inserted in workspace A
    Then the insert fails with a unique constraint error
    And the same hash in workspace B succeeds

  Scenario: Workspace delete cascades
    Given workspaces A and B, each with a presentation, slides and an image
    When workspace A is deleted
    Then A's presentations, slides and images are gone and B's remain

  Scenario: Presentation delete cascades to slides
    When a presentation with slides is deleted
    Then its slides are gone

  Scenario: Image delete clears the slide reference
    Given a slide whose image_id points to an image
    When the image row is deleted
    Then the slide remains with image_id null

  Scenario: User delete clears authorship
    Given a member (not the owner) who created and last updated a presentation and uploaded an image
    When the member's user row is deleted
    Then presentations.created_by, presentations.updated_by and images.created_by are null and the rows remain

  Scenario Outline: Orphan inserts fail
    When <row> is inserted with a non-existent parent id
    Then the insert fails with a foreign-key error

    Examples:
      | row                              |
      | a slide (presentation_id)        |
      | an image (workspace_id)          |
```

## Test Awareness Matrix

| Category | Applicable? | Notes / What to Test |
| --- | --- | --- |
| **Unit Tests (Backend)** | Required | Shared package: registry, `parseDraft`, migration, `parseResponse`, `content` type, all schemas, `ConfigIssue`, `ApiError` meta, error codes, constants, package entry. Server: `slides/registry.test.ts` for the server instance. |
| **Unit Tests (Frontend)** | Not Applicable | No web code changes; the web editor registry is #32. |
| **API Integration Tests** | Required | No routes. Integration level is the database: migration from empty and from `0002_workspaces`, table shape, cascades, set-null and FK failures (AC-15, AC-16) as `*.spec.ts` against a real SQLite. |
| **E2E / Playwright Tests** | Not Applicable | No user-visible change; journeys are #33. |
| **Accessibility (WCAG 2.1 AA)** | Not Applicable | No UI. |
| **Translations / i18n** | Not Applicable | No UI strings. `ConfigIssue.code` is machine-readable for the web to translate later (#32). |
| **Role-Based / Authorization** | Not Applicable | No routes; permission checks arrive with #27 to #30. |
| **Security (OWASP)** | Required | Unit: input validation (strict objects, code-point limits, control-character handling, UUID ids, image `url` pattern refusing absolute URLs) and issue entries never carrying config text (AC-2, AC-11, AC-12). |

### Unit Tests (Backend) — Required

- **What**: `packages/shared/src/slides/registry.test.ts` (rewritten fixture with `draftConfig`/`config`/`defaultConfig`/`response`; creation, order, lookup, duplicate, invalid `configVersion` 0 / -1 / 1.5, default failing draft, `parseDraft` happy/not-ready/unknown/ZodError paths, migration once / not called / future / no `migrateConfig` / bad migration result, `parseResponse` valid / invalid / `null` response / unknown, package entry); `slides/content.test.ts` (AC-5 to AC-8 boundaries 150/151, 1,000/1,001, emoji, cleaning, whitespace-only readiness); `presentations/*.test.ts` (AC-10 to AC-12 boundaries and one-past-each-limit); `api-error.test.ts` (meta, new codes); a constants test (AC-14); `apps/server/src/slides/registry.test.ts` (types `['content']`, `quiz-choice` refused).
- **Why**: AC-1 to AC-14.
- **Watch out for**:
  - Zod 4 `.max()` counts UTF-16 units; use the `[...value].length` refine pattern of `workspaceNameSchema` (`packages/shared/src/workspaces/requests.ts`) for code points.
  - `\n` is itself `\p{Cc}`: normalise `\r\n` then `\r` to `\n` first, then remove `\p{Cc}` except `\n`; count length after cleaning (use `.transform` then a refine, or `z.preprocess`).
  - Use `z.strictObject` (existing pattern) for every request, response and draft schema so unknown keys fail.
  - `UnknownSlideTypeError` must be an exported class so callers can `instanceof` it; the other registry failures may be plain `Error`, but messages must name the type (and versions for AC-3).
  - The issue for content readiness is computed by the type (the `config` schema failing must map to `{ path: 'title', code: 'title_or_body_required' }` exactly once, not a raw Zod message). Do not copy Zod messages into `issues`.
  - The image `url` regex must be anchored (`^…$`) and check both UUIDs.
  - Keep `ApiErrorDetail` non-breaking: `meta` optional.

### API Integration Tests — Required (database level)

- **What**: a new `apps/server/src/presentations/presentation-schema.spec.ts` (or similar) for AC-15 columns/indexes via `PRAGMA table_info`/`index_list`, the upgrade from the first three journal entries, AC-16 cascades/set null/FK failures, and the unique (`workspace_id`, `sha256`); update `SHIPPED_TABLES` in `apps/server/src/db/migrate.test.ts` (and its test name "creates only the auth tables", which is already inaccurate).
- **Why**: AC-15, AC-16.
- **Watch out for**:
  - Follow `apps/server/src/workspaces/workspace-schema.spec.ts`: it copies a prefix of the shipped journal to a temp folder (`writeAccountsBaselineFolder`, two entries); slice three entries for the `0002_workspaces` baseline.
  - `openSqlite` enables `foreign_keys = ON`; open databases through it or FK tests pass vacuously.
  - Deleting the workspace **owner** cascades the workspace (`workspaces.owner_user_id` is `ON DELETE CASCADE`), which would delete the presentation. The set-null test (AC-16 bullet 4) must use a non-owner user as `created_by`/`updated_by`.
  - Other specs that list all tables (for example `auth-tables.spec.ts`, `database.spec.ts`) may need the new tables; run them with `--scope impacted` at review.
  - Drizzle-kit "generated, no drift" (AC-15 bullet 4) is a manual `@code-review` item, not in this matrix.

### Security (OWASP) — Required

- **What**: unit tests named above for strictness, limits, control characters, UUID ids, relative image `url`, `ConfigIssue` strictness, issue entries holding only `path` and `code`.
- **Why**: AC-2 (no config text in issues), AC-7, AC-8, AC-10 to AC-13.
- **Watch out for**: `listPresentationsQuery` must refuse unknown parameters (strict) even though it parses a query object; `cursor` stays opaque (no decoding here).

## Assumptions

- ASSUMPTION-1 (AC-15, nullability): columns the AC does not mark nullable are `NOT NULL` (`title`, `title_search`, `created_at`, `updated_at`, `position`, `type`, `config`, `config_version`, `ready`, `notes`, `image_alt`, `image_decorative`, `sha256`, `width`, `height`, `bytes`); nullable are exactly `archived_at`, `created_by`, `updated_by`, `image_id`. Matches design.md and the existing `invited_by_user_id` set-null pattern.
- ASSUMPTION-2 (AC-15, index names): index names follow the existing `<table>_<columns>_idx` / `_unique` style (for example `images_workspace_sha256_unique`); tests assert columns and uniqueness, not exact names.
- ASSUMPTION-3 (AC-11, `listPresentationsQuery` output): `archived` parses to a boolean (`false` by default), `sort` defaults to `'updated'`, and a blank `q` is omitted from the output (`undefined`).
- ASSUMPTION-4 (AC-11, `imageAlt`): a control character makes `imageAlt` fail (as for the presentation title in AC-10), it is not stripped; only `notes` is cleaned (AC-11 says so explicitly).
- ASSUMPTION-5 (AC-11, `type` and `cursor`): "characters" for `type` (50) and `cursor` (200) means string length (UTF-16 units), unlike the "code points" limits; both are ASCII in practice.
- ASSUMPTION-6 (AC-6, readiness trim): "empty after trimming" uses `String.prototype.trim()` (all Unicode white space), consistent with `presentationTitleSchema` and `workspaceNameSchema`.
- ASSUMPTION-7 (AC-12, timestamps): ISO timestamps are validated with Zod 4 `z.iso.datetime()` (UTC `Z`, optional milliseconds), matching the design.md examples.
- ASSUMPTION-8 (AC-12/AC-13, `ConfigIssue.path`): `path` is any string (no minimum length); only `code` must be non-empty.
- ASSUMPTION-9 (AC-12, `slide.config`): `config` is any JSON object (`z.record(z.string(), z.unknown())`); the type-specific shape is enforced by `parseDraft`, not by the response schema.
- ASSUMPTION-10 (AC-13, `meta`): `meta` is `z.record(z.string(), z.unknown())` and optional on `ApiErrorDetail`; `ErrorStatus` additions (415, 428) are left to #27/#29, as AC-13 does not list them.
- ASSUMPTION-11 (AC-1, `defineSlideType`): the generic signature follows design.md (`TResponse extends z.ZodTypeAny | null`); `slideTypeDefinitions` is a readonly array.
- ASSUMPTION-12 (AC-9, file layout): new shared files are `slides/content.ts`, `slides/errors.ts` (or inside `registry.ts`), `presentations/{requests,responses,limits,image-url}.ts` with an `index.ts` barrel, matching the `workspaces/` layout; limits may live in a `limits.ts` at the package root.

## Discovered Requirements

- None out of scope. The image-alt readiness rule (`image_alt_required`) and the reserved slide-level issue paths are already owned by #27/#28 per design.md.

## Open Questions

None. No approved criterion conflicts with the current codebase: no code outside `packages/shared` uses `parseConfig` or `SlideTypeDefinition`, and the migration chain ends at `0002_workspaces` as AC-15 expects.
