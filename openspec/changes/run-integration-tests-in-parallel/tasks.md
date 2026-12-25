## 1. Run them together

- [x] 1.1 Measure each test's CPU and memory.
- [x] 1.2 `NEEDS` and the tags, in place of `exclusive`.
- [x] 1.3 All 34 pass in one Bazel that may run several at once.
  - 2026-12-25, macOS arm64, 16 cores: all 34 in 6 min 27 s, about eleven at a time.
- [x] 1.4 A note beside the consumer's Node.js digests that the README shows the same ones.
- [x] 1.5 Each nested Bazel gets its test's figures as `--local_resources`.
  - 2026-12-25, macOS arm64: `--announce_rc` in a nested Bazel lists both. With them all 34 pass in 6 min 7 s, and no test's memory passed its figure.

## 2. Gate

- [x] 2.1 Independent review; findings checked.
  - No test relies on running alone, and the table agrees with the measurements. Fixed: the design missed a second way to turn off the measurement 8.3.0 dies of, and what else `exclusive` did.
- [x] 2.2 The four roots; pre-commit; wiki.
- [ ] 2.3 CI: the step's time before and after on both platforms. No gain, or a run out of memory, closes this change.
