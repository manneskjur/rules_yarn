## Why

An install records every link from one workspace to another and creates none
of them (`layout.js`, `workspaceLinks`: "held apart because their target is a
source directory, which the next change links"). A workspace that depends on
another therefore cannot be built or tested from the installed tree: the
dependency is simply absent from its `node_modules`. On a 46-workspace
Backstage project (2,732 pinned packages, Yarn 4.18.0) the install records 161
such links across 38 workspaces and the root, and creates none, so not one
of its workspace packages can run its tests from the tree.

The same project's backend depends on its frontend through `link:../app`, the
shape Backstage's own `create-app` template writes. `link:` is refused before
installing, so that project cannot be installed at all.

## What Changes

- `yarn.install` gains `sources`, a label whose files are the project's own
  files. When given, the install repository copies them into its tree at
  their project paths. It then creates every link from one workspace to
  another, and every `link:` dependency, as a symlink artifact to the copied
  directory.
- Each workspace becomes a target of the install repository,
  `:<workspace>/workspace`, and the root `:workspace`. Each holds the
  workspace's copied files, its `node_modules`, and everything those reach:
  installed packages, and the workspaces it links with their own trees.
  Building one builds nothing it does not reach. A workspace target fails at
  analysis, naming `sources`, when the install was given none.
- `link:` to a directory inside the project is installed as Yarn installs it:
  a symlink to that directory, whose own dependencies are not installed. A
  `link:` outside the project is refused, naming the entry.
- Targets per direct dependency, `:node_modules` and every existing behaviour
  without `sources` are unchanged.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `yarn-dependencies`: `link:` inside the project becomes a supported
  protocol; links between workspaces are created when the install is given
  the project's sources; a requirement that each workspace is a target
  holding only what it reaches.

## Impact

- `yarn/private/extensions.bzl` and `repository.bzl`: the `sources` attribute,
  and the workspace targets in the generated `BUILD` file.
- `check.js`: `link:` entries inside the project are accepted; `layout.js`
  records links to project directories, workspaces and `link:` targets alike.
- `node_modules.bzl`: copying sources, creating project links, and the
  workspace targets' parts.
- `yarn/providers.bzl`: what `YarnNodeModulesInfo` holds for a workspace's
  target.
- README, the API docs, tests, the scenarios and the wiki.
