## Why

`yarn.install` required `workspaces`, the label of every workspace's `package.json`: a hand-kept list of what the root manifest's `workspaces` field already says, which Yarn itself expands. A project with many workspaces keeps dozens of labels in step with its globs by hand (Oja's Backstage lists about 46), and the install's own plan only refused a list that disagreed with Yarn after the fact. The repository owner's rules: tools support upstream conventions fully and never through hand-kept lists, and take what Yarn decides from Yarn's published interface.

## What Changes

- **BREAKING** The `workspaces` attribute of `yarn.install` is removed, with no alias. The project's workspaces are the ones the selected Yarn discovers from the root `package.json`, through `rules_yarn`'s plugin: a new command, `rules-yarn-workspaces`, that roots a project at the checkout's directory and runs Yarn's own discovery (`Project.setupWorkspaces`), any glob the `workspaces` field allows and a workspace's own `workspaces` included, reading neither the checkout's configuration nor its lockfile.
- The install repository watches each discovered workspace's `package.json`, and every place a workspace could appear: for each pattern, the directory its literal leading segments name, the listing (names only) of each directory a glob segment could enter, to the pattern's depth or without bound under `**`, and the `package.json` of each directory the pattern could match. Adding, removing, moving or editing a workspace fetches again; editing a workspace's own files does not.
- Everything that took the list — the staged manifests, the plan's input, `production`'s validation, `hoisted`, the workspace targets, `yarn_project`'s workspaces and the package-script runs — takes the discovered one, sorted.
- The plan's refusal of a listed `package.json` Yarn does not take as a workspace is replaced: the workspaces Yarn takes in the install's copy of the project must be the ones discovered in the checkout. New refusals: a workspace outside the project; a pattern that is absolute, reaches outside the project, or goes up after a glob; a workspace reached only through a symbolic link, which the install does not follow and so could not see change. A lockfile entry for a workspace the project does not have is named as such.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `yarn-dependencies`: "Workspaces" removed and replaced by "Discovered workspaces"; "Refetch on change" covers workspace manifests and the directories a workspace could appear in.

## Impact

- `yarn/private/install/plugin.cjs` (`rules-yarn-workspaces`), `check.js` (`workspaces`, the plan's comparison), `driver.js` (`workspaces` step), `repository.bzl` (discovery, the watches, staging), `yarn/private/extensions.bzl` (`workspaces` removed; `package_json` documents discovery).
- Consumers drop `workspaces` from every `yarn.install`; `e2e/install/` does.
- Tests: `tests/install/workspaces_test.js` (new), `check_test.js`; `tests/integration/install_discovery_test.sh` (new, under 9.2.0 and 8.3.0); every integration fixture that passed `workspaces`.
- README: "Workspaces", the attribute table, the package-script example.
