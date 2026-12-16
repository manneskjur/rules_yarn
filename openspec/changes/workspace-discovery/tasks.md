## 1. Plan

- [x] 1.1 The rule, from the repository owner: no hand-kept list where Yarn decides; Yarn's published interface for what it decides. Remove `workspaces`, discover, watch, keep the repository reproducible. Verified by this change's proposal and design.
- [x] 1.2 Spike: Yarn's discovery against `yarn workspaces list --json`; `readdir(watch = "yes")`, `watch` on missing paths, on files becoming directories and on `<file>/package.json` under Bazel 8.3.0 and 9.2.0; fast-glob 3.3.2's brace expansion, negation, `dot` and `ignore` (design.md, Evidence).

## 2. Tests first

- [x] 2.1 `tests/install/workspaces_test.js`: discovery equals `yarn workspaces list --json` for nested globs, two trees and a workspace's own workspaces, as an exact list; the checkout unchanged; its configuration unread even under the rc file name Yarn reads; a lockfile Yarn cannot read, a workspace outside the project, duplicate names, a missing plugin and a plugin that writes nothing refused.
- [x] 2.2 `tests/install/check_test.js`: the discovered list compared with the copy's; a lockfile workspace the project lacks.
- [x] 2.3 `tests/integration/install_discovery_test.sh`, under 9.2.0 and as `install_discovery_bazel_8_test` under 8.3.0: discovery; edits that fetch nothing; a workspace added under a one-level glob, beside others two levels deep, into a matched directory, under a workspace's own glob and under a glob whose directory did not exist; one removed; a manifest edited; a symbolic link and a pattern outside the project refused; a nested manifest Yarn cannot read fails the fetch, naming no host path, and once fixed the next build succeeds; `**`, braces, `./` and `//`, and an extended glob starting `!(`; writes inside dot directories and `node_modules` under `**` fetch nothing; a workspace added under `**`, under a brace alternative and under a `./`/`//` pattern; a file becoming a directory at a level the glob enters and at one it only matches; a base that is a file; leaf and base links to directories, and a link to a file outside the project, refused, and not kept; links to files inside the project, at a last level and under `**`, accepted, and one re-pointed at a directory refused at the next fetch; a dangling link accepted, and its target appearing as a directory refused at the next fetch; a `node_modules` below a dot segment entered; a quoted brace alternative (a workspace under a quoted alternative holding a comma cannot be locked by Yarn, whose lockfile keys split on commas); absolute, up-after-glob and brace-alternative-outside patterns refused. `install_workspaces_test`: a discovery error in a project in another repository names no host path. `install_fetching_test`: `verify_links = False` defines the install repository with it (`bazel mod show_repo`).

## 3. Implementation

- [x] 3.1 `plugin.cjs` `rules-yarn-workspaces`, on published API only (`Configuration.create`, `Project.find`); `check.js` `workspaces` and the plan's comparison; `driver.js` `workspaces`.
- [x] 3.2 `repository.bzl`: discovery, failing the fetch on any of its refusals; `_watch_reach` (brace expansion, fast-glob's negation test, dot names, links to directories or outside refused anywhere, links to files inside and dangling links watched, `_NOT_ENTERED` as fast-glob's deep and entry filters read it, quoted braces left unexpanded, skipped entries watched, bounded loops failing); the coverage refusal; staging; `workspaces` removed there and from `extensions.bzl`.
- [x] 3.3 Every integration fixture and `e2e/install/` without `workspaces`.
- [x] 3.4 README "Workspaces", attribute docs.

## 4. Verification

- [x] 4.1 `bazel test //tests/install:all` on macOS arm64.
- [x] 4.2 `install_discovery_test` and `install_discovery_bazel_8_test`, and the integration tests that passed `workspaces`, on macOS arm64.
- [x] 4.3 Guards seen red by reverting each alone: the listings unwatched, the candidate `package.json` watches, the missing-directory watch, the staged manifests and candidates together unwatched, the coverage refusal, the outside-pattern refusal, the plan's comparison, the outside-workspace refusal; after review: `Configuration.create` (the checkout's configuration read), the fetch failing on discovery errors, the link refusal at a listed entry and at a base segment, the dangling-link refusal, the dot-name skip, fast-glob's negation test, brace expansion, the file watches at entered and matched levels, and `tag.verify_links` reaching the repository rule.
- [ ] 4.4 A reviewer without this conversation reviews the change. (The parent session.)
- [ ] 4.5 The full gate (`AGENTS.md`, "Before commit") and Linux. (The parent session.)
