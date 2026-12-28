## 1. Tests, failing first

- [x] 1.1 `run_inputs_test`, on Bazel 9.2.0 and 8.3.0: every scenario. It failed first since `yarn_run_test` had no such attribute.
- [x] 1.2 `driver_test`: the arguments, their place, the status file, and what Bazel sets for a test it does not shard.

## 2. Code and documents

- [x] 2.1 `shard_args` in `run.bzl` and `driver.js`.
- [x] 2.2 README.

## 3. Checks

- [x] 3.1 Real Jest 30.2.0, run once outside the suite (2026-12-28, macOS arm64, Bazel 9.2.0), over a workspace with six test files and the script `jest --ci`. Four shards ran 2, 2, 1 and 1 files, each file once. Of eight shards, two had no file and failed with "No tests found, exiting with code 1"; with `--passWithNoTests` all eight passed. Without shards one run had all six.
- [x] 3.2 Review by a reader without the implementation's history (2026-12-28): no fault in the code; four findings in the documents, all fixed.
  - The README said that only `shard_count` shards a test: `--test_sharding_strategy=forced` does too, now a case of `run_inputs_test`.
  - Two limits were missing, both then seen with real Jest: a `--test_arg` naming one test file failed three of four shards and passed with sharding disabled, and a `coverageThreshold` the whole test met failed in two shards of four.
  - The README claimed without a measurement that shards finish sooner: it says they can. `run_inputs_test`'s heading did not name the new requirement.
- [x] 3.3 Wiki regenerated.
- [ ] 3.4 CI green.
