## 1. Placed inputs

- [x] 1.1 Integration cases for each scenario, run first against the unchanged
  rules (`//tests/integration:run_scripts_test`).
  - 2026-12-23: every case failed, `no such attribute 'placed'`.
- [x] 1.2 The `placed` attribute; the same cases pass.
- [x] 1.3 `e2e/install`: a run that uses another workspace's build output,
  `//:embedded_test`, on Bazel 8.3.0 and 9.2.0.
- [x] 1.4 README: "Running package scripts" and the attribute tables;
  `//tests/docs:docs_test` passes.
- [x] 1.5 Independent review; findings checked against a failing test.
  - 2026-12-23: a test given one file built in two configurations read one of
    them at both paths; and on a case-insensitive file system
    `Node_modules/.store/x`, from `placed` or `srcs`, was written into the
    installed tree. Cases added to `run_scripts_test.sh` and
    `tests/run/driver_test.js`, seen to fail, then fixed. The messages now name
    target and path. The README's first example did not need `placed`, and two
    failures that show only when the script runs were not stated; both
    corrected.
  - 2026-12-23, second pass: the check of runfiles paths compared them only for
    equality, so a directory could still hide a file; and an output that exists
    before the script runs passed for its output on a case-insensitive file
    system. The reviewer reproduced both; four cases added, the three in
    `driver_test.js` seen to fail, then fixed.
  - 2026-12-23, third pass: a source directory and a file in it, which are the
    same source files wherever a test finds them, were refused; now accepted,
    with a case. Nothing else found.
  - 2026-12-23, fourth pass, of that exception: sound; the spec, README and
    attribute did not state it, and runfiles paths differing only in case were
    let through, which read one file at both on macOS. Both fixed, the second
    with a case.
- [x] 1.6 Wiki regenerated; `tools/hooks/openwiki_staleness.sh` passes.
