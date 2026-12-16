## Context

The install repository rule staged the workspaces' manifests from `workspaces`, a list of labels, and the plan (published-api) refused a listed manifest Yarn does not take. Yarn already decides the workspaces: `Workspace.setup` expands each manifest's `workspaces` patterns with fast-glob (`onlyDirectories`, `ignore: ["**/node_modules", "**/.git", "**/.yarn"]`), keeps each match holding a `package.json`, and `Project.setupWorkspaces` recurses into each workspace's own patterns (Yarn 4.18.0 bundle). This change takes the list from there and makes the repository fetch again whenever the answer could change.

## Evidence

Runs on macOS arm64 (Darwin 27.2), Node.js 24.22.1, Yarn 4.18.0 (the pinned bundle), Bazel 9.2.0 and 8.3.0 (the binaries `tests/integration` pins), 2026-12-16.

- **Discovery without the checkout's configuration.** `new Project(<dir>, {configuration})` and `project.setupWorkspaces()` (both in `@yarnpkg/core`'s published typings) give `project.workspaces` without reading a lockfile, and with the configuration read where the command runs — a scratch directory holding only the install's settings under a fresh file name — none of the checkout's: a checkout whose `.yarnrc.yml` names a missing plugin and `yarnPath` is read without complaint, and left byte-identical (`workspaces_test.js`). Its result equals `yarn workspaces list --json` over the same checkout for globs two levels deep, two directory trees and a workspace's own workspaces (`workspaces_test.js`). Duplicate names are Yarn's own error.
- **Bazel's watches.** A probe repository rule under 8.3.0 and 9.2.0 (`~/Working/ry-scratch/watchprobe`, not kept): `path.readdir(watch = "yes")` on a directory of the main repository refetches when an entry is added (a directory or a file), and not when a file is added inside an entry; `repository_ctx.watch` on a `package.json` that does not exist refetches when it appears and when it is edited; on a directory that does not exist, when it appears. `install_discovery_test` holds the install to each, under both versions.
- **Why the lockfile alone does not suffice.** Every workspace has a lockfile entry, so adding one changes `yarn.lock`, which fetches again by itself; but a lockfile brought in before the directory (a pull, then a checkout of the files) makes that fetch fail ("yarn.lock resolves workspace … which is not a workspace of the project"), and only a watch on the directories fetches again once the workspace appears. `install_discovery_test` makes each change in that order, and each case fails with its watch removed.

## Goals / Non-Goals

Goals: no list of workspaces in the declaration; every workspace Yarn takes, whatever glob found it; a fetch again whenever a change could change that answer, and none for edits to a workspace's own files; deterministic (sorted) output so the repository stays reproducible; fail closed where the install cannot watch.

Non-goals: following symbolic links in the walk; watching outside the project.

## Decisions

### Yarn discovers, through the plugin, before anything is staged

`driver.js workspaces` runs `yarn rules-yarn-workspaces --project <checkout dir> --output <file>` in `<out>/discover/run`, with the install's settings (only the plugin) under a fresh rc name and the driver's environment, and removes the directory after. The plugin command (`plugin.cjs`) roots a `Project` at `--project` explicitly rather than with `Project.find`, which would read the lockfile and choose the project root by where a lockfile is. `check.workspaces` reports each workspace's directory relative to the project and its own manifest's patterns, sorted; a workspace outside the project is refused. A plugin that is missing or writes nothing is refused as for the other commands. The repository rule then stages each discovered manifest from the checkout and runs the plan as before, with the discovered list as the plan's `workspaces`.

`yarn workspaces list --json` was the alternative: published too, but it runs `Project.find`, so it needs the checkout's lockfile and reads its configuration, and gives no patterns; the plugin already runs before the install.

### What is watched, and its cost

Which directories fast-glob visits is fast-glob's; Yarn publishes no way to ask. `_watch_reach` in `repository.bzl` over-approximates it from the pattern's shape, which is the ruleset's own reading:

- A segment is a glob when it holds any of `* ? [ ] { } ( ) ! + @ \`; a literal one taken for a glob only watches more. The literal segments before the first glob are the base (`..` resolved against the declaring workspace; above the project root is refused), watched for existing.
- From the base, each directory a glob segment could enter has its listing watched (`readdir(watch = "yes")`: entry names, not contents), level by level, to as many levels as the pattern has segments, and every level under a segment holding `**`. A literal segment is followed by name without listing its parent — unless the pattern holds braces or groups, whose alternatives can hold `/`; then every segment is taken for a glob, and the depth bound still holds, since no alternative holds more `/` than the pattern.
- Each directory the pattern could match — at its full depth, or, with groups or `**`, any visited — has its `package.json` watched, existing or not.
- The walk does not enter `node_modules`, `.git` or `.yarn`, which `Workspace.setup` ignores (a copy of Yarn's ignore list, labelled so; entering them would only watch more, at the cost of a pnpm or node-modules tree), and does not follow a symbolic link.
- A negated pattern only removes matches, and is not walked. A pattern that is absolute, reaches above the project or has `..` after a glob is refused.

Every discovered workspace's `package.json` must be among the watched candidates, or the fetch fails naming it: so a workspace the walk did not reach (through a symbolic link, which fast-glob follows) is refused rather than left unwatched. Each staged manifest is also watched for its content.

The cost, against `watch_tree` on the glob bases: `watch_tree` would record every file's content under `packages/`, the workspaces' sources and any `node_modules` included, so any edit anywhere would install again. The listings watched here are of the directories a pattern's own levels name — for `packages/*`, the one listing of `packages`; for `plugins/*/*`, that of `plugins` and of each directory in it — and edits to a workspace's files are not seen (`install_discovery_test`, "Edits no glob could make a workspace of"). Adding a file directly in a listed directory does fetch again; for `**` patterns every directory under the base is listed, which is the tree Yarn walks too.

### The plan's comparison replaces the listed-workspace refusal

The plan's `Project.find` runs on the staged copy, which holds the root's manifest and the discovered ones; it must take exactly the discovered workspaces, or the plan fails naming both lists. A lockfile entry for a workspace the project does not have is "yarn.lock resolves workspace "<dir>" (<locator>), which is not a workspace of the project".

### `workspaces` removed

No alias: a deprecated attribute that is ignored would hide a list that no longer means anything, and one that is honoured would keep the hand-kept list alive. The repository rule's attribute is gone too.

## Risks / Trade-offs

- The watch set is the ruleset's own reading of glob syntax (Decisions). Where it is wider than fast-glob's, a change fetches again for nothing; it is never narrower for the shapes it accepts, and a workspace it did not reach fails the fetch.
- Discovery reads the live checkout, in the main repository or another one (`install_workspaces_test`, "Project in another repository"), through Yarn and through Bazel's watches; a symbolic link inside the project that leads to a workspace is refused.
- A known limit: adding a file directly in a directory a pattern lists fetches again, though no workspace changed.
