## Why

Two records in the archived `retire-eol-presubmit-platforms` claim more than
their evidence shows.

- **Its design's replay known limit lists what the replay does differently
  from Bazel CI's container.** The list is incomplete: it leaves out the
  network, the environment, the mounts, and the uid and gid that
  `bazelci.py` sets (lines 3489-3506 at f906efa). It also leaves out the
  defaults of the Docker plugin that `bazelci.py` uses.
- **Its tasks name a failure "under Bazel 8.x".** It was measured under 8.9.0
  only.

## What Changes

- A dated correction, naming this change, is appended under each of the two
  lines. This follows `correct-the-completion-gate-records`' rule: append,
  never rewrite.
- The corrections state:
  - the four settings in which the replay differs, each against the line of
    `bazelci.py` or of the `docker-buildkite-plugin` (v3.8.0) that sets it;
  - the plugin's defaults, of which only `--init` matches;
  - which Bazel releases the `HOME` claim rests on, by source and by
    measurement.

No behaviour of the ruleset changes, so no spec changes. The commit is a
`docs` commit, which cuts no release.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None.

## Impact

- `openspec/changes/archive/2026-11-29-retire-eol-presubmit-platforms/design.md`
- `openspec/changes/archive/2026-11-29-retire-eol-presubmit-platforms/tasks.md`
