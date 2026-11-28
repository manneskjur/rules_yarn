## Context

See proposal.md for why. Four facts shape the approach.

- **Which file the registry runs.**
  - `publish-to-bcr` copies this repository's `.bcr/presubmit.yml` into each
    new entry unchanged. At v1.5.0 it does so with `fs.copyFileSync`
    (`src/domain/create-entry.ts:124-127`).
  - #11941's copy is blob `2689efe`. That is the same blob as
    `.bcr/presubmit.yml` at `997c06f`.
  - The registry reads the entry's file, not the copy inside the released
    archive. The archive carries one too, since `.gitattributes` does not
    leave `.bcr/` out. The reader is `bcr_presubmit.py`'s
    `get_presubmit_yml` (line 158), used for example at 183, 280 and 322 (at
    bazelbuild/continuous-integration@f906efa).
  - The registry runs `bcr_test_module` once for each pair in
    `matrix.platform × matrix.bazel` (`bazelci.py:1378-1408`).
  - It first prepares the test module (`prepare_test_module_repo`,
    `bcr_presubmit.py:267-346`). It vendors the entry with the highest Bazel
    major listed, then appends `--registry` flags to the test module's
    `.bazelrc`.
  - The entry's file is not attested. `attestations.json` covers
    `source.json`, `MODULE.bazel` and the archive, the three files the
    registry's `docs/attestations.md:39` allows.
- **The platform names.** These are from `buildkite/bazelci.py` at f906efa
  (2026-11-24, the file's latest commit).
  - `PLATFORMS` holds `debian12` (line 515), `debian13` (530), `ubuntu2204`
    (640), `ubuntu2404` (647), `ubuntu2604` (654), `macos` (689) and
    `macos_arm64` (696).
  - `EOL_PLATFORMS` (337-350) holds `debian10`, `debian11` and `ubuntu2004`,
    with every older Ubuntu. Its comment reads "Platforms we no longer
    support".
  - `DEFAULT_PLATFORM` is `ubuntu2404` (735). It is the platform `bazelci.py`
    runs its own steps on, for example at 3712 and 3739.
  - f906efa is the commit that pinned the `ubuntu2604` images. Its message
    says no Docker pull was performed and "Hosted CI still needs to validate
    image pulls".
- **Where the end-of-life signal reaches the registry.**
  - The registry's presubmit builds its own steps (`bcr_presubmit.py:192-224`
    and `571-616`). It does not call `print_project_pipeline`, the function
    whose step warns of end-of-life platforms (`bazelci.py:3728-3741`).
  - What reads `EOL_PLATFORMS` is the registry's automated reviewer. It
    reads the list from `bazelci.py` on `master`
    (`.github/actions/gemini-review/prepare_context.py:30` and `145-153` at
    bazelbuild/bazel-central-registry@1d72634). Its prompt gives the
    comment's fixed example text, "Ex: `debian13`" or "Ex: `ubuntu2404`"
    (`prompt_template.md:85`).
  - The registry's policy lets a PR change a `presubmit.yml`'s platform names
    without a maintainer's `presubmit-auto-run` label (`bcr-policies.md:25`).
- **No current convention to copy.** The published examples disagree, and
  most still list retired platforms:
  - `publish-to-bcr`'s own example template (`templates/.bcr/presubmit.yml`,
    last changed in `92ae43f`, 2025-04-21) names `debian11`;
  - the registry's `docs/README.md` examples name `debian10` and
    `ubuntu2004` (lines 99-100 and 139-140 at 1d72634);
  - rules_shell (`f45c330`) and rules_js (`fe51b52`) list `debian10` and
    `ubuntu2004`;
  - rules_python (`68052f2`) lists `debian13` and `ubuntu2204`.

## Goals / Non-Goals

**Goals:**

- The 0.2.0 entry, and the entry of every release cut after this change, runs
  on no platform in Bazel CI's `EOL_PLATFORMS` at f906efa.

**Non-Goals:**

- Changing which operating systems the presubmit covers, or the Bazel
  versions it runs.

## Decisions

### 1. `debian13` and `ubuntu2404`

- **`debian13`** is the newest Debian in `PLATFORMS`. The alternative was
  `debian12`. So far Bazel CI has retired Debian releases oldest first: its
  list holds `debian10` and `debian11`, not `debian12`. That is an inference
  from this one snapshot, not a stated policy. On that inference, the newest
  stays off the list longest, so the file needs changing least often.
- **`ubuntu2404`**, not the newer `ubuntu2604`. There are three reasons.
  - It is Bazel CI's default platform.
  - The commit that added `ubuntu2604` says its image pulls are not yet
    validated.
  - The repository's own CI already runs `tests/bcr` on Ubuntu 26.04.1
    (`ubuntu-latest` in run 44623160943). Choosing 24.04 tests a release
    that CI does not.
- **Same as the automated review.** Both names are the example text in the
  registry's review prompt. So the entry ends up where that review's check
  expects it.

### 2. Change the entry on #11941 rather than release 0.2.1

The registry runs the entry's `presubmit.yml`, not the archive's copy, and
the entry's file is not attested. Changing it leaves the release, its
archive and the attestations as they are. The registry's policy allows
changing platform names in a PR. The automated review asked for the change on
that PR, with a suggestion.

A 0.2.1 would publish an identical module under a new version only to carry
a different presubmit.

The PR's file becomes byte-for-byte this commit's `.bcr/presubmit.yml`. That
is what `publish-to-bcr` would copy at the next release, so the entry does
not drift from the template.

### 3. Verdicts for the rule this change states

The rule is: no platform the registry runs is in Bazel CI's `EOL_PLATFORMS`
at f906efa.

| Place | Verdict |
| --- | --- |
| `.bcr/presubmit.yml`, `debian10` and `ubuntu2004` | Replaced by `debian13` and `ubuntu2404`. |
| `.bcr/presubmit.yml`, `macos` | Kept. It is in `PLATFORMS` (689) and not in `EOL_PLATFORMS`. |
| `.bcr/presubmit.yml`, `matrix.bazel` `[8.x, 9.x]` | Left as it is. These are Bazel versions, not platforms. |
| #11941's `presubmit.yml` | Becomes the same blob. |
| The v0.2.0 archive's `.bcr/presubmit.yml` | Left as it is. A release cannot change, and the registry does not read this copy. |
| `tests/bcr/` | Left as it is. It names no platform. |
| `.github/workflows/ci.yml`, `release.yml` and `tag.yaml`, `ubuntu-latest` and `macos-latest` | Left as they are. These are GitHub-hosted runner labels, not Bazel CI platforms, so the list does not apply. |
| `.github/workflows/publish.yaml` | Left as it is. It names no platform. For a retry of an old release, see Decision 4. |
| `.bcr/config.yml`, `.bcr/metadata.template.json` and `.bcr/source.template.json`, and #11941's other entry files | Left as they are. None names a platform. |
| `README.md`, "Tested configuration" | Left as it is. It names no Bazel CI platform. Its "Linux x86_64" names no distribution or macOS; that gap is reported, not fixed here. |
| The three wiki pages that cite `.bcr/presubmit.yml` | Regenerated. |
| `publish-to-bcr`'s template and the registry's documentation examples | Left as they are, since they belong to other projects. Their retired platforms are reported, not fixed here. |

`macos_arm64` is not added. Adding it would change which machines the
presubmit covers, which this change does not set out to do. The
repository's CI already runs `tests/bcr` on Apple silicon: `macos-latest` was
macOS 26.7.2 arm64 in run 44623160943.

### 4. A retry of 0.2.0's publish is left to `publish-to-bcr`'s defaults

A retry of the v0.2.0 publish would write the old platforms into the entry
again. `publish-to-bcr` reads the templates at the tag unless the caller
passes `templates_ref`. That input exists "to republish a release whose
templates had errors" (`publish.yaml@v1.5.0:63-67`, used at 186). This
repository's `publish.yaml` does not pass it through.

It is not added here. The 0.2.0 entry is fixed on its open PR, so it needs
no retry. A new input would go into a workflow that only a real release
exercises, for a case that is not expected to arise.

If the PR is ever lost and the publish retried, there are two ways to keep
the new platforms. Either this repository's `publish.yaml` first passes
`templates_ref` through to `publish-to-bcr`, or the new entry gets the same
edit as this change makes.

## Risks / Trade-offs

- **Risk:** Bazel CI may retire `debian13` or `ubuntu2404` in time. The file
  then needs the same change again. The comment above the list names where to
  look.
- **Known limit: older Linux is not covered.** No Linux older than the two
  chosen is tested here: glibc 2.41 and bash 5.2.37 on `debian13`, glibc 2.39
  and bash 5.2.21 on `ubuntu2404`, as measured in the images. The launcher
  runs on the host's shell (`yarn_binary.sh.tpl:1`). The prebuilt Node.js
  links the host's `libc.so.6` (`ldd` in both replays), and Node.js 24.21.0
  needs glibc 2.28 or later (`BUILDING.md:108`). So a break on an older glibc or bash,
  for example `debian12` or `ubuntu2204`, would not show in the presubmit.
- **Known limit: the run here is a replay.** It replays the presubmit's
  steps; it is not the presubmit.
  - What matches:
    - the image digests;
    - `--privileged`;
    - `--init`, which the `docker#v3.8.0` plugin `bazelci.py:3489` uses adds
      by default on Linux (its `hooks/command:70` and `101-102`);
    - a non-root user that has a passwd entry, as `propagate-uid-gid` and the
      mounted `/etc/passwd` give (`bazelci.py:3489-3505`);
    - vendoring with Bazel `9.*`;
    - `bazel test //...` under `8.x` and `9.x`.
  - What differs:
    - the entry comes from a local registry holding only that entry, ahead
      of `https://bcr.bazel.build`;
    - `bazelci.py`'s runner, which adds its own flags, is not run;
    - the `macos` task cannot run on this Linux host. This change leaves
      that platform as it was.
    - Correction, 2026-11-29, in `correct-eol-presubmit-records`: the list
      above is incomplete.
      - **The settings `bazelci.py` passes the plugin** (3489-3506 at
        f906efa). The replay also differs in these:
        - **The network.** The replay uses Docker's default network, not
          `"network": "host"` (3493).
        - **The environment.**
          - CI passes five variables from the agent through `environment`
            (3491, built at 3476): `ANDROID_HOME`, `ANDROID_NDK_HOME`,
            `BUILDKITE_ARTIFACT_UPLOAD_DESTINATION`, `CHECKOUT_DURATION_S`
            and `CHECKOUT_END_TIME`.
          - A sixth, `GOOGLE_APPLICATION_CREDENTIALS`, is added only in the
            `bazel-trusted` organisation (3477-3479, 55). The registry's
            pipeline is `bazel/bcr-presubmit` (825), so it is not added
            there.
          - It forwards the pipeline's variables through
            `propagate-environment` (3495; the plugin's `hooks/command:258-264`
            and `README.md:176-178` at v3.8.0).
          - The replay passes none of these. It sets `REGISTRY_TGZ_B64`, and
            inside sets `HOME`, `USER` and `USE_BAZEL_VERSION`.
        - **The mounts.** No run mounts any of the eight volumes
          (3498-3505).
          - In the two runs as Bazel CI runs them, the user's `/etc/passwd`
            and `/etc/group` entries come from the image instead. On
            `debian13`, `useradd` in the launcher makes them. On
            `ubuntu2404`, they are the image's own `ubuntu` user.
          - The no-passwd run, also on `debian13`, has no entry. It shows
            that the passwd entry matters. Nothing here shows whether the
            other mounts do.
        - **The uid and gid.** `propagate-uid-gid` starts the container as
          the agent's uid and gid (3496; `hooks/command:172-173`).
          - The two runs as Bazel CI runs them start the container as root
            and drop to uid 1000 with `runuser`.
          - The no-passwd run passes `-u 1000:1000` to `docker run`, as the
            plugin passes `-u`.
          - The agent's uid is not recorded, so whether it is 1000 is not
            known.
      - **The plugin's own defaults** (`hooks/command` at v3.8.0). `--init`
        matches. These differ:
        - **The terminal.** The plugin passes `-it` (69, 92-95), where the
          replay passes `-i`.
        - **The checkout.** The plugin mounts the checkout at `/workdir` and
          sets `--workdir` to it (114-120, 150-152). The replay mounts
          nothing and keeps the image's working directory.
        - **The agent.** The plugin mounts the `buildkite-agent` binary and
          passes `BUILDKITE_JOB_ID`, `BUILDKITE_BUILD_ID` and
          `BUILDKITE_AGENT_ACCESS_TOKEN` (71, 217-235). The replay does
          neither.
        - **The shell.** The plugin runs the command under `/bin/sh -e -c`
          (366-372). The replay runs `bash -c`.
  - `buildkite/bcr-presubmit` on #11941 is the real run. It starts once a
    registry maintainer lets it.
