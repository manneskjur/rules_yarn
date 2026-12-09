## 1. Plan

- [x] 1.1 A reviewer without this conversation reviews the plan before code; each finding is checked against documentation, source or a failing test and recorded here.
  - 2026-12-10, a reviewer reading the plan, the install code, the prototype, the Yarn 4.18.0 bundle and the prototype's install state (no Bazel run). All taken into the design and spec:
    - Blocking: a root run held only the workspaces the root reaches, so Yarn saw fewer workspaces than a checkout (`yarn workspace <other>`, `foreach`, a root `tsc` include) and passed on a subset. Every workspace's `package.json` is now in scratch; spanning scripts run over the root's target, widened by the consumer; scenarios for `yarn workspace`, `workspaces list` and a cross-workspace `tsc`.
    - Blocking: links from scratch to the execroot give a file two paths (the prototype's root `tsc` compiled only root files, so it did not show this) and let a walk up from a real path leave scratch. Reached workspaces are now copied and Yarn's project links recreated inside scratch; only the store is linked out, its reach outside the closure a known limit.
    - Blocking: the output and extra-input path model was undecided. A rule's package must now be its workspace's directory, so an output's path is its project path; extra inputs are placed by their project paths; overlaps refused.
    - High: settings in an rc file are missed by a Yarn started elsewhere; they are now `YARN_*` variables, as the install driver sets them, with only the carried settings in the rc.
    - High: the environment was open (Yarn copies it into the script's; `COREPACK_ROOT`; `env` could re-enable the network; host `PATH`). It is now built from nothing, with fixed variables refused in `env`.
    - High: without `CI`, Backstage's test command watches and Jest writes missing snapshots; `CI=true` by default, a scenario for a missing snapshot.
    - High: an output already among the sources passes stale; refused at analysis, with overlaps, `node_modules`, `package.json` and symlinks in outputs.
    - High: the prototype's state was a plain `yarn install`'s, not the driver's, and Yarn silently re-resolves on a bad or stale state. The Evidence says so; the driver checks the state before Yarn runs; task 1.3 runs against the driver's own state; a test compares it across output bases.
    - Medium, taken: the test's launcher is `yarn_binary.sh.tpl`'s with the run driver as entry point; scratch at its real path; outputs copied, not renamed; the spec's isolation claims reduced to what Bazel enforces; the pnpm-only and no-plugins limits stated; run inputs from a provider on the workspace target; scripts emitted by the repository rule so analysis can refuse; `injectEnvironmentFiles` empty; copies writable.
    - Low, taken: `args` unexpanded; `srcs`/`data` as rules_js names them; scenarios added. Not taken: refusing writable paths that lead out of scratch, since scratch's only link out is the store, which the sandbox makes read-only and which outside a sandbox is a known limit.
- [ ] 1.3 Before tests: run the prototype against the install driver's own state (placeholder root, `--mode=skip-build --check-cache`), with the scratch root as designed, a cross-workspace `tsc`, a Jest test, and `yarn workspace <other>`; record it.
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
