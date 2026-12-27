## 1. Tests first

- [x] 1.1 `tests/host_parity` and the CI jobs that install it on four hosts and compare. Seen to fail before the code on `windows-latest` and `windows-11-arm`, 2026-12-27: `yarn.install cannot run on this host (windows server 2025, amd64)` and `(windows 11, aarch64)`.
- [x] 1.2 With the host let through and the install's own code changed, unpacking still failed on Windows (`Maximum call stack size exceeded`, `archive.js`), which 2.4 fixes.

## 2. Code

- [x] 2.1 Windows hosts and their Node.js (`stage.bzl`, `extensions.bzl`, `driver.js`); `extensions_test`, `driver_test`.
- [x] 2.2 Execute bits and `.bin` entries from Yarn's records, links made relative (`driver.js`, `archive.js`, `production.js`); `production_test` derives one tree as Windows and as Linux write it.
- [x] 2.3 Windows' environment for Yarn and for scripts; `driver_test` of the install and of the run.
- [x] 2.4 Unpacking on Windows, and refusing names it reads as paths; `archive_test`, and the CI build on Windows.
- [x] 2.5 The run told where links lead, and links made of their kind (`run.bzl`, `node_modules.bzl`, the run's `driver.js`); `tests/run:driver_test`, and the CI build on Windows.
- [x] 2.6 Bazel before 8.6.0 refused on Windows; the CI step that builds with 8.6.0 and is refused by 8.5.1.

- [x] 2.7 From review: `TEMP` and `TMP` inside the repository, names in another case than a fixed one, paths Windows takes for another, and the pinned Node.js in `digest.sh`; `tests/install:driver_test`, `tests/run:driver_test` and `run_test`, each seen to fail before the code.
- [x] 2.8 From review: `yarn_declarations` and `yarn_production_archive` ask for an executor of Linux or macOS; `declarations_test` and `production_archive_test` in `tests/integration`, seen to fail before the code because Bazel chose the Windows executor. A target's `exec_compatible_with` still counts, seen to fail with an exec group.
- [x] 2.9 From review: the temporary directory's variables are set once each.
- [x] 2.10 A build from Windows on a remote executor of Linux, compared with one from Linux (design.md, "The run is told where links lead"). It showed that two targets of `tests/host_parity` which were only compared could not be built, for want of TypeScript and by a workspace named by its path; both are now right, and CI builds them.

## 3. Documentation

- [x] 3.1 The README's section on Windows, AGENTS.md and the presubmit's comment.

## 4. Before commit

- [x] 4.1 The five roots, the integration tests and pre-commit pass, and a reviewer without the conversation has reviewed the change.
  - 2026-12-27, macOS arm64: the roots pass, one test of `e2e/install` skipped because its native module is built only on Linux; all 34 integration tests pass.
  - 2026-12-27, GitHub Actions run 52093614191: the same install, inputs and action keys on Linux, macOS and Windows on both CPUs, and the package script built on each.
  - 2026-12-27, after 2.7: the roots and all 34 integration tests pass on macOS arm64, the two that run `yarn_run` again after its last edit. GitHub Actions run 52098685975 passes on Linux and both Windows hosts, and their digests equal the one made on that Mac, since no macOS runner was free.
  - 2026-12-27, merged with `published-run` and comparing a build with each flag that names the output directory: GitHub Actions run 52100631580 on Linux and both Windows hosts, and the same digest from macOS arm64.
  - 2026-12-27, merged with `published-run` at #37: the roots and all 34 integration tests on macOS arm64, and the remote builds of GitHub Actions run 52112873541.
- [x] 4.2 The wiki is regenerated.
