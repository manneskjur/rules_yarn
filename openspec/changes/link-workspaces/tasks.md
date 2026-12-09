## 1. Plan

- [ ] 1.1 A reviewer without this conversation reviews the plan before code;
  each finding is checked against documentation or a failing test and
  recorded here.

## 2. Tests first

- [ ] 2.1 `check_test`: a `link:` inside the project, from the root and from a
  workspace, is accepted; one leaving the project is refused, naming the
  entry. Verified red: both accepting cases fail on the current refusal.
- [ ] 2.2 `layout_test`: a `link:` to a non-workspace directory and a link
  between workspaces are both recorded as `projectLinks` with their
  directory. Verified red: `projectLinks` is undefined.
- [ ] 2.3 `e2e/install` gains a `link:` dependency
  (`packages/app` → `link:../../vendor/greeting`), `sources`, and a
  `workspace_test` per case, each taking one workspace's target as runfiles:
  `packages/app` requires `lib` (a `workspace:` link) and `greeting` (a
  `link:` directory) from its own copied file, and its runfiles hold no
  installed package `app` does not reach. A provider test resolves `lib`
  from the target's `YarnNodeModulesInfo.root`. Verified red: no such target
  `:packages/app/workspace`.
- [ ] 2.4 Integration scenarios (`tests/integration`):
  - two workspaces depending on each other: each target requires the other;
  - a workspace's target with no `sources` fails, naming `sources`;
  - a source outside the project fails, naming the file;
  - a link to a directory with no sources fails, naming the link;
  - after editing one workspace's file, building another's target that does
    not reach it runs no copy action (checked from the execution log).

  Verified red, each for its stated reason.

## 3. Implementation

- [ ] 3.1 `check.js` accepts `link:` inside the project, resolved from the
  workspace its `locator` names; `layout.js` renames `workspaceLinks` to
  `projectLinks`; `layout.json` version moves.
- [ ] 3.2 `extensions.bzl`: `sources` on `yarn.install`, documented;
  `repository.bzl` writes it, each project link, the workspace directories,
  and a `yarn_node_modules_part` per workspace into the generated `BUILD`.
- [ ] 3.3 `node_modules.bzl`: a copy action per workspace run by the Node.js
  toolchain; a symlink artifact per project link; each workspace's part,
  computed once with a visited set; the analysis errors the spec names.
  Cite the Bazel documentation used.
- [ ] 3.4 `yarn/providers.bzl` documents `files` and `root` for a
  workspace's target. The README describes `sources`, the workspace targets,
  `link:` and the limits in the design, and drops "linking workspaces to each
  other" from what is not supported.
- [ ] 3.5 Measure the 46-workspace Backstage project: analysis time of
  `:node_modules` with and without `sources`, the size of the generated
  `BUILD`, and the files and build time of one workspace's target against
  the whole tree.

## 4. Gate

- [ ] 4.1 Every root builds and tests, `tests/bcr` included; the integration
  tests pass; Bazel 8.3.0 for `e2e/smoke` and `e2e/install`; pre-commit;
  `openspec validate --all --strict`.
- [ ] 4.2 The wiki is regenerated and the staleness gate passes.
- [ ] 4.3 A reviewer without this conversation reviews the change; each
  finding checked and recorded.
