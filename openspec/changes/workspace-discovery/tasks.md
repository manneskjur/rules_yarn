## 1. Plan

- [x] 1.1 The rule, from the repository owner: no hand-kept list where Yarn decides; Yarn's published interface for what it decides. Remove `workspaces`, discover, watch, keep the repository reproducible. Verified by this change's proposal and design.
- [x] 1.2 Spike: `new Project` with `setupWorkspaces` against `yarn workspaces list --json`; `readdir(watch = "yes")` and `watch` on missing paths under Bazel 8.3.0 and 9.2.0 (design.md, Evidence).

## 2. Tests first

- [x] 2.1 `tests/install/workspaces_test.js`: discovery equals `yarn workspaces list --json` for nested globs, two trees and a workspace's own workspaces; the checkout unchanged and its configuration unread; a workspace outside the project, duplicate names, a missing plugin and a plugin that writes nothing refused.
- [x] 2.2 `tests/install/check_test.js`: the discovered list compared with the copy's; a lockfile workspace the project lacks.
- [x] 2.3 `tests/integration/install_discovery_test.sh`, under 9.2.0 and as `install_discovery_bazel_8_test` under 8.3.0: discovery; edits that fetch nothing; a workspace added under a one-level glob, beside others two levels deep, into a matched directory, under a workspace's own glob and under a glob whose directory did not exist; one removed; a manifest edited; a symbolic link and a pattern outside the project refused.

## 3. Implementation

- [x] 3.1 `plugin.cjs` `rules-yarn-workspaces`; `check.js` `workspaces` and the plan's comparison; `driver.js` `workspaces`.
- [x] 3.2 `repository.bzl`: discovery, `_watch_reach`, the coverage refusal, staging; `workspaces` removed there and from `extensions.bzl`.
- [x] 3.3 Every integration fixture and `e2e/install/` without `workspaces`.
- [x] 3.4 README "Workspaces", attribute docs.

## 4. Verification

- [x] 4.1 `bazel test //tests/install:all` on macOS arm64.
- [x] 4.2 `install_discovery_test` and `install_discovery_bazel_8_test`, and the integration tests that passed `workspaces`, on macOS arm64.
- [x] 4.3 Guards seen red by reverting each alone: the listings unwatched, the candidate `package.json` watches, the missing-directory watch, the staged manifests and candidates together unwatched, the coverage refusal, the outside-pattern refusal, the plan's comparison, the outside-workspace refusal.
- [ ] 4.4 A reviewer without this conversation reviews the change. (The parent session.)
- [ ] 4.5 The full gate (`AGENTS.md`, "Before commit") and Linux. (The parent session.)
