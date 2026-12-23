## 1. What a run holds

- [x] 1.1 `run_inputs_test`, failing first on the code as it was, with `all_workspaces` left out of its rules: Yarn listed `c`, the lockfile held `bintool`, and `a`'s test ran again after each change to `c` and after a workspace was added.
- [x] 1.2 The workspaces each one reaches and the lockfile of those, from the plugin; `plugin_test` holds each lockfile to Yarn's own `--immutable` check on a project of those workspaces alone.
- [x] 1.3 `all_workspaces`, and the refusal of a manifest the run does not reach.

- [x] 1.4 Every manifest and the whole lockfile for a workspace that holds others, after a consumer found two checks of its whole project that would have passed having checked less (2026-12-24); the warning in the README and the attribute's documentation for the workspaces this does not cover.

## 2. Names that do not move

- [x] 2.1 Extractions named after the package and copies after the workspace: adding a workspace extracts only its new package and copies only its own files.

## 3. Record

- [x] 3.1 README, the example in `e2e/install`, and this change's spec.
- [x] 3.2 Independent review; findings checked against a failing test.
  - 2026-12-24: four findings. A workspace declared by one that does not enclose it was left without the workspace declaring it, so Yarn did not have it in the project: fixed, with a `plugin_test` case that failed first. A package with peers that workspaces share can still run a script again: the claims are narrowed, and the proposal records it. The list of what runs every script again left out the root's other files, Node.js and the run's programs: added. The new test ran on one Bazel version: it now runs on 8.3.0 too, where it showed that a test runs again for any version change, which the proposal records.
