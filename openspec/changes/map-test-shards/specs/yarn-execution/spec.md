## ADDED Requirements

### Requirement: Shards of a script's test
A test of a workspace's script SHALL let its rule give the arguments that have the script run one shard, in which the shard's number, counted from 1, and the number of shards are filled in, after every other argument of the test; SHALL give them only when Bazel shards the test; and SHALL tell Bazel then, and only when the rule gives them, that the script shards.

#### Scenario: Sharded test
- **WHEN** a test has three shards, and its runner takes the shard as an argument the rule gives
- **THEN** three shards run, and each test file in exactly one of them

#### Scenario: Test Bazel does not shard
- **WHEN** the same test runs with `--test_sharding_strategy=disabled`
- **THEN** one run has every test file

#### Scenario: Number of shards given on the command line
- **WHEN** the same test runs with `--test_sharding_strategy=forced=2`
- **THEN** two shards run, and each test file in exactly one of them

#### Scenario: Failure in one shard
- **WHEN** a test file fails in the second of three shards
- **THEN** the test fails, and Bazel names the second shard

#### Scenario: More shards than test files
- **WHEN** a runner that fails without test files is given more shards than it has files
- **THEN** the test fails, and passes when the runner is told that no test files is a pass

#### Scenario: Shards without their arguments
- **WHEN** a rule asks for shards and gives no arguments for them, and its script does not say that it shards
- **THEN** Bazel fails the test

#### Scenario: Arguments that do not name the shard
- **WHEN** the arguments leave out the shard's number or the number of shards
- **THEN** analysis fails, naming what is missing
