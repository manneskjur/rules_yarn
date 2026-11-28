## 1. Correct

- [x] 1.1 Append a correction under the replay's "What differs" list in the
  archived design. Verified: each difference is checked against
  `bazelci.py` at f906efa, the `docker-buildkite-plugin` at v3.8.0, the
  replay's launcher and script, and its logs.
  - 2026-11-29: the correction scopes itself to the settings `bazelci.py`
    passes the plugin:
    - the network (3493);
    - the environment: the `environment` key (3491, built at 3476-3479) and
      `propagate-environment` (3495; plugin `hooks/command:258-264`,
      `README.md:176-178`);
    - the eight volumes (3498-3505);
    - the uid and gid (3496; plugin `hooks/command:172-173`).

    It also covers:
    - the plugin's defaults, which differ in the terminal (69, 92-95), the
      checkout and working directory (114-120, 150-152), the agent binary
      and its variables (71, 217-235) and the shell (366-372); only
      `--init` matches;
    - that the agent's uid is not recorded.
- [x] 1.2 Append a correction under "Under Bazel 8.x" in the archived tasks.
  Verified: `tools/test/test-setup.sh` at every 8.x and 9.x release tag, and
  `debian13-nopasswd.log`.
  - 2026-11-29. In all 19 releases from 8.0.0 to 8.9.0 (13 of them from the
    8.3.0 floor), line 66 sets `HOME` and no line exports it. 9.0.0 adds
    `export HOME` at line 67.
  - The no-passwd run failed at 8.9.0's `bazel test`. It never ran
    `bazel test` under 9.x, though it ran `bazel vendor` under 9.3.3.

## 2. Review and gate

- [x] 2.1 A reviewer without this conversation reviews the corrections.
  Verified: each finding is checked against its source and recorded here.
  - 2026-11-29: no blocker. Five should-fixes and three nits, each checked
    against the cited source and taken:
    - **The environment.** `propagate-environment` forwards pipeline
      variables, not the agent's environment. The `environment` key's five
      variables were missing.
    - **The passwd entry.** It was made inside the image on `debian13`
      only; on `ubuntu2404` it is the image's own.
    - **The count.** "Four ways" holds only for the settings `bazelci.py`
      passes. The sentence is scoped to them, and the plugin's other
      defaults are named as not compared.
    - **9.x.** The no-passwd run did reach 9.x for `bazel vendor`, so the
      correction now says it never ran `bazel test` under 9.x.
    - **Naming.** The corrections name this change, as
      `correct-the-completion-gate-records` does. This change exists so the
      branch is named after it.
    - **Nits:**
      - the gid and `runuser`, and that the agent's uid is unknown;
      - "the one that matters" narrowed to what the no-passwd run shows;
      - the replay's own variables named.
  - 2026-11-29, second round, on the rewritten corrections: no blocker. One
    should-fix and three nits, each checked and taken:
    - **The uid and mounts bullets held for two of the three runs.** They
      are now scoped to the two runs as Bazel CI runs them. The no-passwd
      run is described on its own: `-u 1000:1000`, and no entry.
    - **Nits:**
      - **The count of five variables** is now backed by the trusted
        organisation's sixth variable (3477-3479) and by the registry's
        pipeline (825). `THIS_IS_TRUSTED` is defined at 55; the review
        cited 51-54.
      - **"None was compared" recorded what was not done.** The plugin's
        defaults are now listed against `hooks/command`.
      - **The proposal** says uid and gid.
- [x] 2.2 Before the commit, the gate passes:
  - `bazel build //... && bazel test //...` in the root, `e2e/smoke`,
    `e2e/install` and `tests/bcr`;
  - `bazel test //tests/integration:integration_tests`;
  - `pre-commit run --all-files`;
  - the wiki staleness gate.

  Verified: each command's output.
  - 2026-11-29, run under `bash` with each exit code collected; the overall
    code was 0.
    - The roots: the root 42 of 42, `e2e/smoke` 2 of 2, `e2e/install` 7 of
      7 and `tests/bcr` 1 of 1.
    - The integration suite: 8 of 8.
    - Every test result came from Bazel's cache, because only files under
      `openspec/` changed.
    - `pre-commit run --all-files` and `tools/hooks/openwiki_staleness.sh`
      passed.
