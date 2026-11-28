## 1. The file

- [x] 1.1 `.bcr/presubmit.yml` lists `debian13`, `ubuntu2404` and `macos`.
  A comment names where the names and the end-of-life list come from.
  Verified: each name is checked against `PLATFORMS` and `EOL_PLATFORMS` in
  `bazelci.py` at f906efa (design, Context).
  - 2026-11-29: `debian13` (530), `ubuntu2404` (647) and `macos` (689) are in
    `PLATFORMS`, and none is in `EOL_PLATFORMS` (337-350). The file parses as
    YAML. Apart from `matrix.platform` and the comment, it equals blob
    `2689efe`.
- [x] 1.2 The 0.2.0 entry passes on both new platforms. Verified: the replay
  of the presubmit's steps (design, Risks) passes `bazel test //...` under
  `8.x` and `9.x` in each image. The images are
  `gcr.io/bazel-public/debian13@sha256:ae003c17…` and
  `gcr.io/bazel-public/ubuntu2404@sha256:4bc65868…`, the amd64 digests in
  `IMAGE_HASHES` at f906efa. No spec scenario covers this change, so there
  is no red test to write; 1.1 checks the file against its source.
  - 2026-11-29 KST (the logs' 2026-11-28T19:18Z).
  - **The registry.** Each replay vendored `parkrevil_rules_yarn@0.2.0` with
    Bazel `9.*`, from a local registry ahead of `https://bcr.bazel.build`.
    That registry held the entry's `metadata.json`, `MODULE.bazel`,
    `source.json` and patch, taken from the PR's head `7a17b02`. The patch's
    digest matched `source.json`.
  - **How they ran.**
    - Each log begins with the run's `docker run` line, the script run
      inside, and the sha256 of the launcher (`9e370977…`), of the replay
      script (`44d2e66a…`) and of the registry files.
    - Each log then records the user, its passwd entry or its lack of one,
      the glibc and the bash. Under 9.x it also records `ldd` of the Node.js
      binary Bazel fetched.
  - **The two runs as Bazel CI runs them:**
    `docker run --rm --init --privileged -i <image@digest>`. Inside, uid 1000
    gets a passwd entry if it has none, and runs the script through
    `runuser`.
    - `ubuntu2404`: Ubuntu 24.04.5 LTS, uid 1000 `ubuntu`, glibc 2.39, bash
      5.2.21. `//:yarn_version_test` passed under 8.9.0 and under 9.3.3.
      Node.js links `/lib/x86_64-linux-gnu/libc.so.6`.
    - `debian13`: Debian 13 (trixie), uid 1000 `ci`, glibc 2.41, bash
      5.2.37. `//:yarn_version_test` passed under 8.9.0 and under 9.3.3.
      Node.js links `/lib/x86_64-linux-gnu/libc.so.6`.
  - **A third run on `debian13`, with `-u 1000:1000` added.** The image has no
    passwd entry for that uid; the log says "no passwd entry for uid 1000".
    - Under 8.9.0, `yarn --version` failed with `uv_os_homedir returned
      ENOENT`.
    - The cause is in Bazel 8.9.0's `tools/test/test-setup.sh:66`, which sets
      `HOME` without exporting it. 9.3.3 exports it, at line 67. Node.js
      therefore falls back to the passwd entry, which this run lacks.
    - Bazel CI gives the user an entry (`bazelci.py:3496-3499`), so the
      registry's run is not affected.
  - Earlier runs, whose commands were not logged, are not relied on here.

## 2. Review

- [x] 2.1 A reviewer without this conversation reviews the change. Verified:
  each finding is checked against its source and recorded here.
  - 2026-11-29: two blockers, six should-fixes and several nits. Each was
    checked against the cited source and taken.
  - **Blockers:**
    - **"Plus a trailing newline" was false.** The PR's blob `2689efe` is
      `.bcr/presubmit.yml` at `997c06f` byte for byte, and `publish-to-bcr`
      uses `fs.copyFileSync`. The newline came from `jq` in an earlier
      comparison. The entry is now compared by blob (4.1).
    - **"The newest Ubuntu" was false.** `ubuntu2604` is at
      `bazelci.py:654`. `ubuntu2404` is now chosen on what the sources say
      (design, Decision 1).
  - **Should-fixes:**
    - The claim that older releases test nothing more had no evidence, and
      the launcher's shell and Node.js's glibc contradict it. It is removed,
      and stated as a known limit.
    - The archive does carry `.bcr/presubmit.yml`. What holds is that the
      registry reads the entry's file (`get_presubmit_yml`).
    - The end-of-life warning step is not in the registry's pipeline. The
      signal is the automated reviewer, which reads `EOL_PLATFORMS`.
    - The verdict table gained the archive's copy, `README.md`,
      `release.yml` and `tag.yaml`, `publish.yaml`, the wiki and the upstream
      examples.
    - The goal no longer claims a retry of an old release. It was recorded
      as a known limit (`publish.yaml@v1.5.0:186`); the second round
      superseded that, and it is now design Decision 4.
    - The registry entry is changed after this repository's commit exists
      and against its blob (section 4).
  - **Nits:** commits cited for the other rulesets and for
    `bcr_presubmit.py`; line ranges corrected; the review's example text
    named as such; "oldest first" labelled an inference; "the template"
    disambiguated.
  - 2026-11-29, second round, on the corrected change: no blocker, and every
    first-round finding resolved. Each finding below was checked against its
    source and taken.
    - **Should-fixes:**
      - **The retry was not a known limit.** `publish-to-bcr` has
        `templates_ref` for exactly this case (`publish.yaml@v1.5.0:63-67`).
        The retry is now a decision with its reason (design, Decision 4).
      - **The replay's command and environment were in no log.** Both images
        were run again with one command, which each log records, together
        with the user, the glibc and the bash (1.2).
      - **`--init` was missing from what matches.** Bazel CI's plugin adds it
        (`docker-buildkite-plugin` v3.8.0, `hooks/command:70`, `101-102`).
        It is now listed.
    - **Nits:**
      - the goal is scoped to f906efa;
      - the `get_presubmit_yml` uses are marked as examples;
      - the replay registry's files are named;
      - the dates name their time zone;
      - `prepare_context.py` is cited at 30 and 145-153;
      - the other `.bcr/` templates and entry files have a verdict row;
      - the integration suite's exit code is recorded (3.2).
  - 2026-11-29, third round, on the second round's fixes: no blocker.
    Decision 4 and every glibc and bash figure are backed. One should-fix,
    taken: the commands of the earlier `debian13` runs were in no log. The
    no-passwd case was run again with a logged command, and 1.2 now relies
    only on logged runs. Nits taken:
    - `ldd` of Node.js is recorded, not inferred;
    - Decision 4 says the case "is not expected to arise", and names
      `publish.yaml` passing the input through;
    - the first round's retry line is marked superseded;
    - the logs carry the scripts' sha256.
  - Outside this change, reported to the maintainer on 2026-11-29 rather than
    fixed:
    - `README.md`'s "Tested configuration" names "Linux x86_64" only.
    - Under Bazel 8.x, a test running a `yarn_binary` fails for a user with
      no passwd entry (1.2).
      - Correction, 2026-11-29, in `correct-eol-presubmit-records`: the
        failure was measured under 8.9.0 only. The rest rests on source.
        - **Every 8.x release.** That is all 19, from 8.0.0 to 8.9.0, among
          them the 13 from the 8.3.0 floor on.
          `tools/test/test-setup.sh:66` sets `HOME`, and no line exports it.
        - **9.0.0 and later.** 9.0.0 adds `export HOME` at line 67.
        - **So:** the failure is expected, but not measured, on every 8.x
          release the module accepts. On 9.x it is not expected, because
          9.x exports `HOME`. That is not measured either: the no-passwd
          run stopped at 8.9.0's failure and never ran `bazel test` under
          9.x. It did run `bazel vendor` under 9.3.3.
    - `publish-to-bcr`'s template and the registry's documentation examples
      name retired platforms.

## 3. Wiki and gate

- [x] 3.1 Regenerate the wiki. Verified: `tools/hooks/openwiki_staleness.sh`
  exits 0.
  - 2026-11-29, after the review. One update run rechecked the four claims
    citing `.bcr/presubmit.yml`.
    - `operations/publishing` confirmed two of them and gained a paragraph
      and a claim on where the platform names come from (lines 4-8).
    - The `tests/bcr` claims on `operations/version-pinning` and
      `testing/verification-strategy` were re-anchored to lines 1-2 and
      9-10, which carry the module path and the Bazel versions.
  - `tools/hooks/openwiki_staleness.sh` exits 0.
- [x] 3.2 Before the commit, the gate passes:
  - `bazel build //... && bazel test //...` in the root, `e2e/smoke`,
    `e2e/install` and `tests/bcr`;
  - `bazel test //tests/integration:integration_tests` in the root;
  - `pre-commit run --all-files`;
  - `openspec validate --all --strict`.

  Verified: each command's output.
  - 2026-11-29: the roots passed, with the root 42 of 42, `e2e/smoke` 2 of
    2, `e2e/install` 7 of 7 and `tests/bcr` 1 of 1. The integration suite
    passed 8 of 8, with exit code 0.
  - Every test result came from Bazel's cache. No file this change touches
    is an input to any target, so the inputs are those of `997c06f`.
  - `pre-commit run --all-files` passed over the staged change, and
    `openspec validate --all --strict` passed 5 of 5.

## 4. The registry entry, after this repository's commit

- [x] 4.1 #11941's `modules/parkrevil_rules_yarn/0.2.0/presubmit.yml` becomes
  the committed `.bcr/presubmit.yml`, in one commit on the PR's branch.
  Verified:
  - `git hash-object` of the branch's file equals that of the committed file;
  - the PR's checks pass on that commit, apart from `buildkite/bcr-presubmit`,
    which waits for a maintainer.
  - 2026-11-29, after commit `e3172ab`.
    - **First attempt.** The contents API added `3d1a6c9` on top of the PR's
      `7a17b02`. Two checks failed on it.
      - `cla/google` failed because the commit carried a `Co-Authored-By`
        trailer for `noreply@anthropic.com`, which has no CLA.
      - `check-file-sync` failed because the branch predated BCR `main`'s
        latest `tools/bcr_validation.py` (`4e10001`).
    - **The fix.** One commit was built on BCR `main` (`1d72634`).
      - It is `d21bcb8`, with the six files of `7a17b02`, whose
        `presubmit.yml` is now this commit's.
      - It has `7a17b02`'s message and author (the GitHub noreply address),
        and no trailer.
      - The force update of the branch to it was refused to the agent, so
        the maintainer ran it.
    - **The result.**
      - The PR has one commit, `d21bcb8`.
      - Its `presubmit.yml` is blob `0ac1549`, as is `e3172ab:.bcr/presubmit.yml`.
      - `cla/google`, `check-file-sync`, `pre-commit`,
        `generate_module_diff`, `dismiss_approvals`, `notify_maintainers` and
        `buildkite/bazel-central-registry/pr` pass.
      - `buildkite/bcr-presubmit` is pending.
- [x] 4.2 The review comment gets a reply naming that commit. Verified: the
  reply is on the thread.
  - 2026-11-29: a reply under bazel-io's comment (discussion_r4728470645).
    It was first written naming `3d1a6c9`, then edited to name `d21bcb8`
    once the branch was rebuilt.
