# Changelog

All notable changes are listed here. Versions follow [Semantic Versioning](https://semver.org/). Add a
line under "Unreleased" with each change that users or operators notice.

## Unreleased

## 1.2.1 - 2026-12-29

- The check mark next to "Correct" on quiz slides is level with the word.

## 1.2.0 - 2026-12-29

- Poll slides with one or several choices, live results and an option to hide them until the reveal.
- A new design with a logo and a side menu, and an editor and presenter view laid out for desktop screens.
- Larger text on the big screen, a large join code and QR code before the start, and restyled phone pages.
- Operators can set `SIGNUP_CODE`, so that a new account needs the code or a pending invitation.

## 1.1.0 - 2026-12-29

- Quiz question slides with timed scoring, and a leaderboard and podium on the big screen.

## 1.0.0 - 2026-12-26

First tagged release.

### Added

- Host accounts with email and password, email verification, password reset and account management.
- Workspaces with roles, email invitations and member management.
- A presentation library with archive, duplicate and copy between workspaces.
- A presentation editor with content slides and image uploads.
- Live sessions: join code, link and QR code, lobby, presenter view, phone remote and big screen, also
  on a venue PC through a display link.
- Reconnecting after a dropped connection or a server restart.
- `GET /api/health` reports the release version.
