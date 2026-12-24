## 1. Deciding without extracting

- [x] 1.1 Measure the parts of the comparison on the consumer's tarballs.
- [x] 1.2 `extract_test`: a plain tarball accepted with no bsdtar to run, and each shape that must be left to it; failing first.
- [x] 1.3 `plainlyGives` in `extract.js`.

## 2. Times

- [x] 2.1 `driver_test` and `install_tarballs_test`: the time by phase, in the log alone; failing first.
- [x] 2.2 The driver's phases and the rule's line.

## 3. Record

- [x] 3.1 The consumer's install before and after: time, and every file the same.
- [x] 3.2 README and this change's spec.
- [x] 3.3 Independent review; findings checked against a failing test.
  - 2026-12-24: four kinds of tarball were accepted that bsdtar extracts otherwise or refuses: a drive letter, numbers that are not octal, GNU headers, and a prefix under another magic. Each has a case that failed first. Fuzzed against bsdtar after the fixes on macOS, 59,818 tarballs, 19,154 of them accepted, with no difference.
  - 2026-12-24: a second review of those fixes found no other such tarball. A directory with a size, the group and second device numbers and the memory limit had no case that failed without their guard; each now has one, seen to fail with the guard removed.
  - 2026-12-24: a third review, by the coordinating session, fuzzed the reader against bsdtar on Linux arm64: 34,749 of 122,000 altered tarballs accepted, with no difference. It found that a file its group or others may execute and its owner may not differs between Yarn and bsdtar whatever the umask; such a tarball is now left to bsdtar, by a case that failed first. Four checks, and the size and checksum in the list of numbers, have no case that fails without them alone, because another check refuses the same tarballs; each is marked as a backstop in the code.
- [x] 3.4 Wiki.
- [ ] 3.5 Targeted tests, and the full run in CI.
  - 2026-12-24: `extract_test`, `driver_test`, `install_tarballs_test`, `install_reproducible_test` and `install_reproducible_bazel_8_test` pass.
