## 1. Tests, failing first

- [x] 1.1 `install_builds_test`: the pinned make, no autoconf, a consumer's make, an executor of musl, a make that does not run, no C/C++ toolchain.
  - 2026-12-27: failed before the change, on macOS arm64: the first five for want of the labels and the pin, the last since every target of the install failed. Pass with it on 9.2.0 and 8.3.0. That a make does not run is checked on Linux alone, in CI.
- [x] 1.3 `build_start_test`: Node.js that does not start. On Alpine the message names musl and the constraint, where the system said only `not found`; on Ubuntu the build starts (2026-12-28, arm64 containers).
  - 2026-12-28: also `build.js` with a make that does not run. That a consumer's is not put down to musl failed before the code told the two apart; the pinned one's message passed already.
- [x] 1.2 `docs_test`: the rule is public and documented.

## 2. Code and documents

- [x] 2.1 The pins, each fetched and its SHA-256 compared (2026-12-27): https://conda.anaconda.org/conda-forge/linux-64/make-4.4.1-hb9d3cd8_2.conda and https://conda.anaconda.org/conda-forge/linux-aarch64/make-4.4.1-h2a6d0cb_2.conda.
- [x] 2.2 The rule, the toolchains, the constraint, the action. Locks of the roots, and the integration tests' downloads, each list by its command on its platform, with all 32 tests passing: macOS arm64, and Linux x86_64 in an emulated container, whose copy of the tests gave Bazel a longer download timeout, since the recorder answers only once it has a whole file (2026-12-28).
- [x] 2.3 README.

- [x] 2.4 `better-sqlite3` built and loaded in an Ubuntu 24.04 arm64 container with no make, compiler or Python of its own, since CI has no Linux arm64 runner (2026-12-28, Bazel 9.2.0, and the first with 8.3.0 too): with the pinned make; with `@make//:make`, built from source, as the README shows; and refused, naming it, with a make that does not run.

## 3. Checks

- [x] 3.1 Review by a reader without the implementation's history.
  - 2026-12-27: a package's own command that names `make` still found the host's; the lists of downloads were edited by hand; the case without a C/C++ toolchain took a message that was not its own; the README overstated which toolchain comes first, what a platform of musl that does not say so meets, and when the make was checked; three citations led nowhere. All fixed. `dependency-build-scripts` still describes the module this replaces, and stays, as the record of that change.
  - 2026-12-28, second: the constraint was said to keep a Node.js that needs glibc off a platform of musl, which it does not; on executors all of musl the action that unpacks a package fails first, which is now said; the script's `echo` changed backslashes in the system's message; a package can get the host's make in more ways than one. Fixed.
  - 2026-12-28, third: the README's example, with the C/C++ toolchain the README names, gave a platform of musl a make for glibc; Python was left out of what such a platform needs; the example's comment on one of its two lists led to a toolchain that is never taken. Fixed in the README and in `build.sh`'s message, and the README says that no module has been built on musl.
  - 2026-12-28, fourth: where a consumer's own make did not run, the error put it down to musl, which holds for the pinned one alone; the record of another, shelved change was in this one. Fixed.
- [x] 3.2 Wiki regenerated.
- [ ] 3.3 CI green on Linux, macOS and both other Bazel versions.
