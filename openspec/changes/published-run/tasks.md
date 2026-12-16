## 1. Plan

- [x] 1.1 The owner's rule: Yarn's published API, never private internals; the run's relocation of `.yarn/install-state.gz` goes. Verified by this change's proposal and design.
- [x] 1.2 Spike (`~/Working/yarn-run-spike/`): a plugin linker over the tree and a command running `executeWorkspaceScript`, byte-identical with Yarn's own `yarn run` in 29 comparisons; the pnpm linker unusable without its record (design.md, Evidence).
- [x] 1.3 Audit of the build (`build.js`, `builds.js`, the build rules) for private internals or Yarn logic of the ruleset's own. Verified by design.md, "A named package's build is Yarn's decision" and "Gaps".

## 2. Tests first

- [x] 2.1 `tests/run/plugin_test.js`: ground truth from the pinned Yarn's own `yarn run` and pnpm linker on the project as installed; environment, binaries, arguments, streams and status of ten scripts; a workspace with peers; nested `yarn` writing its state outside the root; a read-only store; every location against the pnpm linker's; the owner of each location; `yarn run` inside an installed package; a missing package, also with a directory of its name above the root; the command's refusals; install refused. Verified by `node --test` and `bazel test //tests/run:plugin_test`.
- [x] 2.2 `tests/run/driver_test.js`: the command line, the home folder's plugin, the selected linker, a missing plugin refused. Verified by `bazel test //tests/run:driver_test`.
- [x] 2.3 `tests/integration/run_scripts_test.sh`: a nested `yarn run` in the root script with the root listed after it; the script seeing `nodeLinker` as the run's; the stale-state cases removed. Verified by `bazel test //tests/integration:run_scripts_test`.
- [x] 2.4 `tests/install/plugin_test.js`: the build the hook reports for each package of a fixture installed for AIX, against expectations written from the fixtures. `tests/install/builds_test.js`: the policy over Yarn's decision. `tests/integration/install_builds_test.sh`: a build the project disables refused with Yarn's reason. Verified by `bazel test //tests/install/...` and `bazel test //tests/integration:install_builds_test`.

## 3. Implementation

- [x] 3.1 `yarn/private/run/plugin.cjs`: `TreeLinker` and `rules-yarn-run`. Verified by 2.1.
- [x] 3.2 `yarn/private/run/driver.js`, `run.bzl`, `info.bzl`, `BUILD.bazel`: the plugin in the home folder's configuration, the linker selected, the command run; `install_state`, `install_name` and `yarn_version` dropped from `YarnRunWorkspaceInfo`. Verified by 2.2 and 2.3.
- [x] 3.3 `state.js`, `state_test`, the `yarn_bundles` repository and `install_state.bin` removed. Verified by `bazel build //...` and `bazel mod deps --lockfile_mode=update` leaving `MODULE.bazel.lock` unchanged.
- [x] 3.4 `yarn/private/install/plugin.cjs` `buildOf`; `OUTPUT_VERSION` 2; `builds.js` over Yarn's decision; `driver.js` taking the hook's report; `build.js` labelled as the ruleset's own. Verified by 2.4.
- [x] 3.5 README: running package scripts, the run's linker, known limits, native modules. Verified by reading against design.md.

## 4. Verification

- [x] 4.1 `bazel test //tests/install/... //tests/run/...` on macOS arm64.
- [x] 4.2 `run_scripts_test` and `install_builds_test` on macOS arm64 (macOS covers the build's refusals only); `e2e/install` `bazel test //...`.
- [x] 4.3 Guards seen red by reverting each alone (listed in the change's report).
- [ ] 4.4 Linux, where named packages are built. (The parent session.)
