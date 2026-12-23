## 1. What a run holds

- [x] 1.1 `run_inputs_test`, failing first on the code as it was, before any attribute: Yarn listed `c`, the lockfile held `bintool`, and `a`'s test ran again after each change to `c` and after a workspace was added.
- [x] 1.2 The workspaces each one reaches and the lockfile of those, from the plugin; `plugin_test` holds each lockfile to Yarn's own `--immutable` check on a project of those workspaces alone.
- [x] 1.3 An attribute for every workspace, and the refusal of a manifest the run does not reach.

- [x] 1.4 Every manifest and the whole lockfile for a workspace that holds others, after a consumer found two checks of its whole project that would have passed having checked less (2026-12-24); the warning in the README and the attribute's documentation for the workspaces this does not cover.

- [x] 1.5 Opt-in, after the coordinating review of the pull request (2026-12-24) found that by default `yarn constraints` of a leaf workspace passed where a workspace it does not reach broke a constraint: `reached_workspaces_only` in place of the attribute of 1.3, and the refusal of the commands that look through the whole project. Its independent review found that a script could hide the refusal, as `yarn workspaces list | wc -l` does, and pass: the run now fails, with a case in `run_inputs_test` and `driver_test`. It also found `yarn version --all` missing from the list: fixed. The coordinating review then found it refused in a project a script makes for itself too: the setting now names the run's project, with a case in `plugin_test` that failed first and one in `run_inputs_test`. The independent review of that found it let a copy of the run's project through, and on macOS the project named in another letter case: both refused now, with cases in `plugin_test`. Letting `foreach --recursive` through was tried and withdrawn: the reviewer showed it pass with nothing run, for a colon-named script of a workspace the run lacks. `plugin_test` failed before the refusal; `run_inputs_test` fails without it, and without the walk to a declaring workspace.

## 2. Names that do not move

- [x] 2.1 Extractions named after the package and copies after the workspace: adding a workspace extracts only its new package and copies only its own files.

## 3. Record

- [x] 3.1 README, the example in `e2e/install`, and this change's spec.
- [x] 3.2 Independent review; findings checked against a failing test.
  - 2026-12-24: four findings. A workspace declared by one that does not enclose it was left without the workspace declaring it, so Yarn did not have it in the project: fixed, with a `plugin_test` case that failed first. A package with peers that workspaces share can still run a script again: the claims are narrowed, and the proposal records it. The list of what runs every script again left out the root's other files, Node.js and the run's programs: added. The new test ran on one Bazel version: it now runs on 8.3.0 too, where it showed that a test runs again for any version change, which the proposal records.
