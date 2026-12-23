## 1. The guard

- [x] 1.1 Reproduce the refusal: `tools/hooks/protect_generated_test.sh` on
  macOS 27.3 with `/bin/realpath` first on PATH.
  - 2026-12-23: 17 failures, each `expected=allow got=deny`, with
    `realpath: illegal option -- m`.
- [x] 1.2 Add the `realpath` without `-m` cases, and run them against the
  unchanged guard.
  - 2026-12-23: `an ordinary file, with GNU grealpath` failed, 18 failures in
    all. The two refusal cases pass on the old guard too, which refuses
    everything.
- [x] 1.3 Choose the program by running it.
  - 2026-12-23: one failure left, `a symlink standing in for a generated
    file`, `expected=deny got=allow`: the throwaway repository is under
    `/var`, a symlink to `/private/var`.
- [x] 1.4 Compare the spelled path by directory identity, and reach the test's
  repository through a symlink on every host.
  - 2026-12-23: `failures: 0` on macOS (Bash from Homebrew and `/bin/bash`
    3.2) and, three times over, in `debian:bookworm-slim`.
  - 2026-12-23: CI's `ubuntu-latest` is Ubuntu 26.04, whose coreutils (uutils
    0.10.0) is one program acting by the name it is called by. The test's
    stand-in `grealpath`, a link, was no program there: one failure,
    reproduced in `ubuntu:26.04`. It is now a script; `failures: 0` there, in
    `ubuntu:24.04` and on macOS. The guard itself was right. Reviewed
    independently: the row still fails against a guard that never tries
    `grealpath`.
- [x] 1.5 Independent review; findings checked against a failing test.
  - 2026-12-23: no path the old guard refused is permitted. Case variants
    (`openwiki/INDEX.md`) were permitted, by the old guard too: three cases
    added, seen to fail, fixed. "Every ancestor is examined" had no test: one
    added, which fails when the walk stops at the nearest. A stand-in reached
    through a directory alias is a known limit (design.md). Empty standard
    input and a `null` payload name no file, and pass, as before this change.
- [x] 1.6 Regenerate the wiki pages citing the guard;
  `tools/hooks/openwiki_staleness.sh` passes.
