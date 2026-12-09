## 1. Plan

- [ ] 1.1 A reviewer without this conversation reviews the plan before code; each finding is checked against documentation, source or a failing test and recorded here.
- [x] 1.2 Spike, before tests: run a workspace's script and a root script through Yarn 4.18.0 in a Bazel action, to settle whether `yarn run` needs an install state and how outputs leave the action.
  - 2026-12-10, macOS arm64, Bazel 9.2.0, darwin-sandbox, a prototype rule in `e2e/install` (not committed): recorded in the design's Evidence. `yarn run` needs the pnpm linker's record in Yarn's install state, which holds absolute paths; relocated to the action's scratch root, the workspace and root scripts ran and their outputs were moved to declared directories.

## 2. Tests first

- [ ] 2.1 Fixture workspaces in the integration consumer with scripts covering each scenario: Yarn's environment, a dependency's binary, a nested `yarn`, resolution from copied files, a root script, outputs as files and directories, a failing script, host configuration ignored, and the refusals. Seen red.
- [ ] 2.2 Unit tests for the run driver's relocation of the install state and its scratch root, and for the install driver keeping the state with the placeholder root. Seen red.
- [ ] 2.3 `e2e/install`: a workspace's script as a test and as an action, on the committed workspaces.

## 3. Implementation

- [ ] 3.1 Install driver: keep Yarn's install state with the project root replaced by the placeholder; the generated `BUILD` exports it and the lockfile and the carried configuration for the run.
- [ ] 3.2 `yarn/private/run/`: `yarn_run` and `yarn_run_test`, and the driver (scratch root, configuration, state relocation, `yarn run`, outputs).
- [ ] 3.3 Public API in `yarn/defs.bzl`; README: the rules, what runs and what does not, the known limits; Yarn's install-state format named as the dependency it is.

## 4. Verify

- [ ] 4.1 Every root builds and tests, `tests/bcr` included; the integration tests pass; Bazel 8.3.0 for `e2e/smoke` and `e2e/install`; pre-commit; `openspec validate --all --strict`; Linux (OrbStack) and CI.
- [ ] 4.2 The wiki is regenerated and the staleness gate passes.
- [ ] 4.3 A reviewer without this conversation reviews the change; each finding checked and recorded.
