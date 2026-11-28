## Why

The registry's automated review of the 0.2.0 entry flags `debian10` and
`ubuntu2004` in its `presubmit.yml` as end-of-life on Bazel CI (bazel-io on
bazelbuild/bazel-central-registry#11941, 2026-11-19).

The review reads that list from Bazel CI itself. It is `EOL_PLATFORMS` in
`buildkite/bazelci.py`, which at bazelbuild/continuous-integration@f906efa
holds both platforms, under the comment "Platforms we no longer support".

The entry's file is what `publish-to-bcr` copies from `.bcr/presubmit.yml`,
so every later release would carry the two platforms as well.

## What Changes

- `.bcr/presubmit.yml` runs the test module on `debian13`, `ubuntu2404` and
  `macos`, with a comment naming where the platform names and the end-of-life
  list come from.
- The 0.2.0 entry's `presubmit.yml` on #11941 becomes a byte-for-byte copy of
  the new `.bcr/presubmit.yml`, as `publish-to-bcr` copies it.
- The wiki pages that cite `.bcr/presubmit.yml` are regenerated.

No behaviour of the ruleset changes, so no spec changes. The commit is a `ci`
commit, which cuts no release.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None.

## Impact

- `.bcr/presubmit.yml`.
- `modules/parkrevil_rules_yarn/0.2.0/presubmit.yml` on #11941's branch.
- The wiki pages citing the file: `operations/publishing`,
  `operations/version-pinning` and `testing/verification-strategy`.
