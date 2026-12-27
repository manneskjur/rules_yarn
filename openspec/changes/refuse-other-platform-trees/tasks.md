## 1. Tests, failing first

- [x] 1.1 `install_targets_test`: a dependency's target and the whole tree fail for a platform the install does not name, by default and with others named. They built (2026-12-27): three cases failed, with the build succeeding.
- [x] 1.2 The same test: a dependency with no such package, a platform none is for, one that is named, and a package left out for its libc build. These passed before and after.
- [x] 1.3 `plugin_test`: the platforms each left out package is for, a negated `os` and a libc included.
- [x] 1.4 From the review: Linux named without a libc, a package script's action, and both platforms named.

## 2. Code and documents

- [x] 2.1 The plugin's report, the failing action, one table of platform names.
- [x] 2.2 README: the check, its limits, the upgrade.

## 3. Checks

- [x] 3.1 Independent review, three rounds; findings checked against Yarn's code or a failing test.
  - 2026-12-27, first: an install that names Linux on a Mac without a libc passed while it held no libc's package; a script that runs on the host fails for another target platform, which was not said; production closures were written up as a limit, where it is a decision; the message named a value `supported_architectures` does not take. All fixed, the second by saying it.
  - Second: a package that excludes one named platform is left out for the others, unseen. Fixed, with a case.
  - The coordinating session: a platform without an `os` or `cpu` constraint was never compared, and is refused now; a missing libc alone is all the message asks for. Cases failed first (2026-12-27).
  - Third: for such a package the message may first ask to name a platform that does not help; the next build says so. Left as it is: the build fails either way.
  - `hoisted_test` built the host's tree of an install for Linux x64 alone, which a Mac now refuses, as it should. No macOS runner had run it on this branch; a run on macOS arm64 showed it (2026-12-27). It builds that tree for Linux x64 now. The other integration tests passed there, with the changes stacked on this one.
  - `tests/host_parity`, merged from below, installs `esbuild` for Linux x64 alone, and its root's packages are in every workspace's tree, so a Mac was refused `packages/app:build` (2026-12-28). `esbuild` is in a workspace of its own now, and CI expects macOS and Windows to be refused that one, and to build it with `--platforms` naming Linux. Seen on macOS arm64; Windows is left to CI.
- [x] 3.2 Wiki regenerated.
- [ ] 3.3 CI green on Linux, macOS and both other Bazel versions.
