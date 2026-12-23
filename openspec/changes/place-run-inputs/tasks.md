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
  - 2026-12-23, adversarial review of the pull request: project paths that
    differ only in case were compared as two, so a file could land inside a
    placed directory on macOS, or be refused, by the order of the inputs. Every
    comparison now takes them for one, outputs and workspaces' directories
    included, with eight cases seen to fail; and the driver refuses what only
    the disk takes for one. Copies share blocks on Linux where the disk can;
    Node.js cannot on macOS.
  - 2026-12-23, review of that fix: two workspaces, or two checked-out files,
    that differ only in case were refused where the disk has both; two outputs
    the disk takes for one were both given. Fixed, with a test of each; the one
    of two checked-out files needs a disk that tells case apart, so it runs on
    Linux only.
  - 2026-12-23, last pass: what only the disk takes for one was still let
    through for `node_modules` (spelt with a long s), for an output inside an
    input directory and for one output inside another; and two outputs reached
    through a link the script made were refused. All fixed, with cases in
    `driver_test.js`; the two exceptions for case are now in the spec. Its
    reviewer then found the first still open where a workspace has no
    `node_modules` yet, and one link under two spellings; both fixed, with cases.
- [x] 1.6 Wiki regenerated; `tools/hooks/openwiki_staleness.sh` passes.
