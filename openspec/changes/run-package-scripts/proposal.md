## Why

An install gives each workspace a target holding its files, the workspaces it links and the packages they reach, but nothing runs anything in it. A project's own work is in its `package.json` scripts: on a 46-workspace project built on Backstage every package has `lint`, `test` and `build` scripts (`backstage-cli package lint`, `backstage-cli package test`, `backstage-cli package build`), and the root's scripts call `yarn workspace backend build` and `tsc`. Without a rule that runs those scripts as Bazel actions and tests, a consumer either runs them outside Bazel, uncached and against a tree Bazel did not build, or writes a rule per tool that imitates what `yarn run` does and drifts from it whenever the project's scripts change.

## What Changes

- Two public rules run a workspace's `package.json` script over that workspace's target, through the Yarn the install selected, as `yarn run <script> [args]`, so a script gets Yarn's own shell, environment and binaries, `yarn` itself included:
  - `yarn_run`: an action, whose declared outputs (files and directories, relative to the workspace) are what the script writes.
  - `yarn_run_test`: a test, whose status is the script's exit status.
- The script runs with no network, no Yarn cache, no global folder and no configuration from the host: Yarn reads the project's lockfile and a configuration the rule writes, and its home, temporary and cache folders are in the action's scratch space.
- A script that does not exist, a workspace target from another install, or an output that leaves the workspace is refused at analysis or before the script runs, naming it.
- Linux and macOS, as the rest of the ruleset.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `yarn-execution`: a new requirement, "Package scripts"; "Declared support boundary" no longer lists running project scripts as uncovered.

## Impact

- New public rules in `yarn/defs.bzl`; a new `yarn/private/run/` with the rules and the action's driver.
- The install driver keeps the install state Yarn writes when it lays the project out, with its root replaced by a placeholder; the run relocates it to the action's scratch root, since `yarn run` finds packages through it. This depends on Yarn's internal install-state format, tested for each supported Yarn version.
- The install repository exports the lockfile and the configuration the install carries, for the run.
- Integration tests run scripts in fixture workspaces: environment, binaries, nested `yarn`, outputs, failures, refusals, and isolation from the host's configuration. `e2e/install` runs a workspace's script as a test and as an action.
- README.
