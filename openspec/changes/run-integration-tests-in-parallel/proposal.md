## Why

The tests in `tests/integration/` each run a Bazel of their own and are tagged `exclusive`, so they run one after another. That is most of the CI time: in run [51723031847](https://github.com/manneskjur/rules_yarn/actions/runs/51723031847) their step took 50 min 7 s on macOS and 42 min 28 s on Ubuntu. Most of them use about one core.

## What Changes

- **Each test says what it needs**, as `resources:cpu` and `resources:memory` tags with measured amounts, in place of `exclusive`. Bazel then runs as many at once as the host has room for.
- **Each test's own Bazel is held to the same amounts.**

## Capabilities

### Modified Capabilities

None. Nothing here changes what the ruleset does or how a consumer uses it, so `.openspec.yaml` sets `skip_specs: true`.

## Impact

`tests/integration/BUILD.bazel` and `consumer.sh`. Also a comment in `tests/integration/install_consumer/MODULE.bazel`, which says that the README shows the same Node.js digests.
