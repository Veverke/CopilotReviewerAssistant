# Change Log

All notable changes to the "Copilot Reviewer Assistant" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## [Unreleased]

### Added

- PR picker lists **every** open PR from all detected repositories (drafts included) and offers a **Hide drafts / Show drafts** toggle.
- A **Show all open PRs** row widens the picker to every open PR (and a **Show only my PRs** row narrows it again) without re-fetching or changing settings.
- Cards show the review title when the Copilot review carries one, and how long ago the review was left (e.g. `30m ago`).
- The file-name chip is a link to the matching review comment on GitHub.
- **Group by → Date** groups comments by day, newest first.
- Copilot's own severity (`copilot_code_review_severity`) is displayed when GitHub reports one, instead of being overwritten by the local heuristic.

### Changed

- `copilotReviewer.prFilter` gained the `"all"` value: PRs are no longer hidden when they have no open Copilot review.
- `copilotReviewer.prFilter` now defaults to `"created"`: the picker starts with the open PRs **you authored** (drafts included) instead of the hundreds of open PRs a busy repository can hold.
- The open-PR list follows GitHub pagination, so repositories with more than 100 open PRs are listed completely.

### Fixed

- Only a single PR appeared in the picker: PRs without an open Copilot review were dropped, and the previous default filter (`"assigned"`) hid PRs the user had neither authored nor been assigned to.
- Every card showed **"Changes recommended"** as its title. Copilot's current review summary opens with a verdict heading (`### 🟡 Changes recommended`) that was being parsed as the review title, so the same status landed on every comment of the review. A verdict is now treated as status, never as a title, and each card shows the finding title Copilot lists for that comment in the review summary (e.g. *Exclude continue-on-error stages from retry reports*).

## [1.0.0] — 2026-04-30

### Added

- Initial public release.
- Fetches all pending Copilot review comments (both *Commit Suggestion* and *Fix with Copilot*) from a GitHub PR via the REST API.
- Generates an AI work plan per suggestion before applying any changes.
- Webview panel with per-suggestion checklist, complexity tagging, and sort/group controls.
- Applies fixes directly to the local workspace using the VS Code Language Model API.
- Git integration: stage, commit, and push with an auto-generated commit message.
- Automatic GitHub authentication via VS Code's built-in auth provider.
- Outdated/resolved comment filtering and closed/merged PR warning banner.
- Per-item retry on LM quota exhaustion.
- `copilotReviewer.additionalBotLogins` setting for custom bot accounts.
- `copilotReviewer.preFillFromClipboard` setting to pre-fill the PR URL from clipboard.