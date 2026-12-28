## Why

Bazel's `shard_count` runs a test as several at once and gives each its number in `TEST_SHARD_INDEX` and `TEST_TOTAL_SHARDS`. Test runners such as Jest take theirs as an argument, `--shard=<i>/<n>`, so a `yarn_run_test` could not be sharded without a wrapper script in the consumer's project. A consumer's longest Jest tests take 240 s and more.

## What Changes

- `yarn_run_test` gains `shard_args`, such as `["--shard={shard}/{total}"]`: the arguments of a shard, after the test's `args` and any `--test_arg`. `{shard}` counts from 1.
- With it a sharded run creates `TEST_SHARD_STATUS_FILE`, without which Bazel fails a sharded test (`StandaloneTestStrategy.java`, Bazel 8.3.0 and 9.2.0).
- A test Bazel does not shard has none of the arguments and runs whole: Bazel sets `TEST_TOTAL_SHARDS` to 0 there.
- `shard_args` without `{shard}` or `{total}` is refused at analysis.

Nothing changes for a test without the attribute.

## Impact

`yarn/private/run/run.bzl`, `yarn/private/run/driver.js`, README, tests.

What the approach cannot do:

- It cannot tell whether the script shards. One that ignores the arguments runs the whole test in every shard and passes.
- It makes nothing cheaper: each shard is a run of its own, and an edit runs all of them.
- Jest fails a shard with no test file unless it is given `--passWithNoTests` (`runJest.ts`, Jest 30.2.0). The rule does not count test files: which files are tests is the runner's to say.

Left as it is: the run's messages do not name the shard. Bazel prints `(shard 2 of 3)` after the test's label and keeps a log for each shard under `shard_2_of_3/`, which `run_inputs_test` checks.
