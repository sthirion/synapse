# Ticket Tracker Project Info (Template)

> Detailed tracker reference for agents. Copy this file to `project-info.md` and fill in
> your project's real values. Agents read `project-info.md` for backlogs,
> work-item type usage, and a running log of recent work items.
>
> Machine values the scripts need (org, project, area path, labels, field keys)
> live in `.github/scripts/tracker/tracker.config.json` instead. This file holds the human/LLM context.
> This example uses Azure DevOps terminology — adapt for your tracker (GitHub Issues, Jira, etc.).


## Backlogs

| Team | Backlog | URL |
| ---- | ------- | --- |
| `<team>` | `<backlog name>` | `<backlog url>` |

## Work Item Types

| Type         | Use For                  | Key Fields                                 |
| ------------ | ------------------------ | ------------------------------------------ |
| `User Story` | Feature requirements     | Description, Acceptance Criteria           |
| `Bug`        | Defects and regressions  | ReproSteps, SystemInfo, Priority, Severity |
| `Task`       | Implementation sub-tasks | Description, Original Estimate             |

## Recent Work Items

> Optional running log agents can append to for quick reference.

| ID    | Type | Title |
| ----- | ---- | ----- |
| `<id>` | `<type>` | `<title>` |
