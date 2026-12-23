## 1. Scripts

- [x] 1.1 Cases in `production_test.sh`, run first against the unchanged driver (2026-12-23): all three failed. The root's script ended Yarn's focus with an error, the workspace's left `node_modules/marker`, and the package's left `postinstall-ran`, both refused by the comparison with Yarn's tree.
- [x] 1.2 The scripts taken out of the copy, by the function the archive uses; the same cases pass.
- [x] 1.3 Independent review; findings checked against a failing test.
  - 2026-12-23: two findings, fixed with cases. The pin target's files lacked `scripts.js`, which a test had not noticed since runfiles are links into the source tree; and a `null` entry of `dependenciesMeta`, which Yarn takes with a warning, failed the fetch.
