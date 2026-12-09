## 1. Plan

- [ ] 1.1 A reviewer without this conversation reviews this design before code; each finding is checked against Bazel source, documentation or a failing test and recorded here.
  - 2026-12-10, a reviewer re-deriving the Bazel citations at 8.3.0 and 9.2.0 (sources in `/tmp/rev-ry/{b83,b92}`): all correct. It closed the open question on implicit watching (`path(label)` watches nothing by default in either version: 8.3.0 `StarlarkBaseExternalContext.java` 2261-2273, `BuildLanguageOptions.java` 303; 9.2.0 2354-2378, 290; re-read at 8.3.0 here), and noted that 9.2.0's link check takes an absolute link outside every Bazel root as safe, so only the test enforces "no absolute path". Both are in design.md, Evidence. Findings, each taken:
    - Blocking: `current` made reproducible. `host` already keys OS and CPU on both versions, and Yarn's libc is null on macOS; on Linux `host` gains a libc suffix from the first step of Yarn's `getLibc`, and a mismatch is refused. An install is reproducible whenever it succeeds and `host` determines what `current` resolves to, so e2e's own example (`current` for all three keys) and tool-only installs are cached (design.md, "The host is in the key").
    - Should-fix: the consumer's `b()` disables the contents cache by default, so that `touch_pins` and `install_host_test.sh` 43-50 are not checked against cached trees; only the new tests opt in (task 2.1).
    - Should-fix: the acceptance measurement builds `packages/app`, case 3 uses e2e's `current` install, the baseline is re-taken as the build measured (the spike's 4.77 s was a query), the criterion is every spawn a disk-cache hit, and case 3 shows the cost of validating `@nodejs_*`, `@bsd_tar_*`, `js_yaml` and the distribution.
    - Should-fix: `yarn.js`'s second consumer, `yarn_project(yarn = "yarn.js")` (`repository.bzl` 295), takes the distribution's label too.
    - Should-fix: the host check cannot be an integration test of `repository.bzl` (visibility `//yarn/...`); it is a pure function in `driver.js`, unit-tested in `//tests/install:driver_test`.
    - Should-fix: "Another host" is tested by asserting `host` is among the repository's attributes with the host's value.
    - Should-fix: 8.3.0 needs its own pinned Bazel binaries for the integration tests (task 2.6).
    - Should-fix: the absolute-path scan covers the output user root, the repository cache, the install base, `$work` and every real path, not a `/tmp` substring.
    - Should-fix: the Yarn bundle (`repository.bzl` 126) is watched, so an `override_repo` of the distribution installs again (task 3.2, spec "Yarn distribution overridden").
    - Should-fix: no test-only counter variable; the second fetch is checked structurally (the repository is a link into `contents`, and the candidate count is unchanged).
    - Should-fix: the requirement names everything the contents depend on that design.md concedes: the fork's bsdtar, YAML parser and programs, and the filesystem's case sensitivity.
    - Nit: a new fork version refetches through recorded inputs, not the `.bzl` digest (`repository.bzl` loads nothing); design.md says so.
    - Nit: copies are written with `executable = False`.
  - 2026-12-10, a reviewer reading the revised plan (a8afa39): nothing blocking. It confirmed `host` is faithful to Yarn 4.18.0's `getLibc` (`nodeUtils.ts` 28-67: the header decides first; the process report runs only when it is undecided; `YARN_*_OVERRIDE` applies only under `YARN_IS_TEST_ENV`). Findings, each taken:
    - Should-fix: design.md said the extension reads `ldd` afresh in every output base; a reproducible extension is kept in the output base's hidden lockfile with empty evaluation factors (8.3.0 `BazelLockFileModule.java` 174-185; 9.2.0 `SingleExtensionEvalFunction.java` 151-176) and the `ldd` read is not recorded (`ModuleExtensionContext.java` 86). The extension declares `os_dependent` and `arch_dependent`; a `host` that does not match installs for the real host and is not reproducible, instead of failing; tested in `driver_test`.
    - Should-fix: "Another host" uses `bazel mod show_repo @npm`.
    - Nit: whether `current` is determined by `host` is decided in the same pure function as the host check, `reproducibility`.
    - Nit: the distribution's apparent name in the tree, if a run shows extension repositories see each other by it.
    - Nit: the 8.3.0 binaries' SHA-256s taken from the release's `.sha256` files; `bazel_binary_test.sh` takes the expected version as an argument (task 2.6).
    - Nit: the contents cache check counts directories, since 8.3.0 keeps `N` and `N.recorded_inputs`.
- [ ] 1.2 Audit every `repository_ctx.watch`, `watch_tree`, `path`, `read`, `getenv`, `os` and `execute` in `repository.bzl` and `extensions.bzl`, and every environment and filesystem read in `driver.js`, `state.js`, `conditions.js` and `pin.cjs`; record for each whether it reaches the tree and which key or recorded input covers it.

## 2. Tests first

- [ ] 2.1 `tests/integration/consumer.sh`: `b()` passes `--repo_contents_cache=`; a second function, used only by the new tests, leaves it on. Existing integration tests pass unchanged.
- [ ] 2.2 `tests/integration/install_reproducible_test.sh`: two project paths, two output bases, contents cache disabled; byte-identical trees; the absolute-path scan over the output bases, output user root, repository cache, install base, `$work`, the project paths and their real paths. Seen red on today's code.
- [ ] 2.3 Same test, contents cache on: a fresh output base's `external/<install repo>` is a link into `contents` and the candidate count is unchanged; `@npm//:packages/app/production` with a shared disk cache has every spawn a disk-cache hit. Seen red (no candidate is written today).
- [ ] 2.4 Same test: a failed install writes no candidate; `host` is among the repository's attributes with the host's value (`bazel mod show_repo @npm`). An undetermined libc is covered by 2.5, since no test host lacks a decided `ldd`.
- [ ] 2.5 `//tests/install:driver_test`: `reproducibility` as design.md, Tests, says, the mismatch case included; the driver's host string for the running host matches what the test computes.
- [ ] 2.6 `MODULE.bazel`: `bazel_8_3_0_binary_<platform>` pinned by the SHA-256 in the release's `bazel-8.3.0-<platform>.sha256`; `//tests/integration:bazel_8` selecting it; `install_reproducible_test` run under 8.3.0 as a second target. `bazel_binary_test.sh` takes the expected version as its second argument: `.bazelversion`'s content for `:bazel` (the test reads `$(rlocationpath //:.bazelversion)` as today) and `8.3.0` for a second target, `bazel_8_binary_test`, over `:bazel_8`.

## 3. Implementation

- [ ] 3.1 `extensions.bzl`: compute and pass `host`, with the Linux libc suffix from `/usr/bin/ldd`, and `distribution`; declare `os_dependent` and `arch_dependent`.
- [ ] 3.2 `repository.bzl`: copy staged files and `node_modules.bzl` (`executable = False`); watch Node.js, bsdtar and the Yarn bundle (`attr.yarn`) explicitly, beside the programs and js-yaml; delete the driver's configuration and intermediate files; reserved names after deletion; `repo_metadata(reproducible = True)` under the stated condition.
- [ ] 3.3 The generated `BUILD` file: the pin target and `yarn_project` take the Yarn bundle by label; `pin.cjs` finds its programs, the bundle, js-yaml and its configuration through runfiles.
- [ ] 3.4 `driver.js`: `reproducibility`, written for the rule; placeholders for working paths in error text.

## 4. Verify and document

- [ ] 4.1 Acceptance measurement, four cases with case 3's breakdown, on e2e and (after manneskjur/oja#4338) Backstage; record the times in design.md.
- [ ] 4.2 `install_reproducible_test` under 9.2.0 and 8.3.0.
- [ ] 4.3 README: installs are kept in Bazel's repository contents cache, what decides it (the host, libc on Linux), and that `supported_architectures` keeps its meaning and default.
