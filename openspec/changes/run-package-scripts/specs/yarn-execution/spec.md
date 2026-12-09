## ADDED Requirements

### Requirement: Package scripts

The ruleset SHALL run a workspace's own `package.json` script, as an action whose declared outputs are what the script writes at their project paths, or as a test whose status is the script's exit status, through the Yarn the install selected (`yarn run <script> <args>`), in a project root that holds every workspace's `package.json`, copies of the files of every workspace the run's workspace reaches, and the links Yarn writes into the project, with the installed store as its only link out, and no other file the checkout lacks, and no `yarn.lock` but the root's; a test's script SHALL have, when Bazel sets them, the test-specific variables of the Test Encyclopedia's initial conditions that do not name the runfiles tree or the test's temporary directory: `XML_OUTPUT_FILE`, `TEST_UNDECLARED_OUTPUTS_DIR`, `TEST_UNDECLARED_OUTPUTS_ANNOTATIONS_DIR`, `TEST_WARNINGS_OUTPUT_FILE`, `TEST_INFRASTRUCTURE_FAILURE_FILE`, `TEST_LOGSPLITTER_OUTPUT_FILE`, `TEST_PREMATURE_EXIT_FILE`, `TEST_SHARD_INDEX`, `TEST_TOTAL_SHARDS`, `TEST_SHARD_STATUS_FILE`, `TESTBRIDGE_TEST_ONLY`, `TEST_RUN_NUMBER`, `TEST_RANDOM_SEED`, `TEST_TARGET`, `TEST_SIZE`, `TEST_TIMEOUT` and `BAZEL_TEST`. Its environment SHALL be built from nothing: Yarn's settings fixed by the ruleset, with the network disabled in Yarn and the action tagged `block-network`, home, temporary, cache and global folders inside the action's scratch space, no Yarn configuration but what the run writes and what the install carries, and `CI` set unless the rule says otherwise. Before Yarn runs, the install state SHALL be checked to be readable, to hold the pnpm linker's record, and to match the lockfile. A script the workspace does not have, a rule outside the workspace's directory, a declared output that leaves the workspace, overlaps a source, an extra input or another output, or names `node_modules`, `package.json` or `yarn.lock` at any depth, and an environment variable the ruleset fixes SHALL be refused at analysis, naming it.

#### Scenario: Script as an action
- **WHEN** a workspace's script writes a file and a directory and its rule declares both
- **THEN** building the rule gives them with what the script wrote

#### Scenario: Script as a test
- **WHEN** a test runs a workspace's script that exits non-zero
- **THEN** the test fails, with the script's output in its log

#### Scenario: Yarn's environment
- **WHEN** a script prints `npm_package_name`, `npm_lifecycle_event` and `CI`, runs a binary of a dependency, and runs `yarn --version`
- **THEN** it prints the workspace's name, the script's name and `true`, the binary runs, and the version is the install's Yarn

#### Scenario: Another workspace through Yarn
- **WHEN** a workspace's script runs `yarn workspace <other> run <script>` for a workspace it does not reach, and `yarn workspaces list`
- **THEN** Yarn finds the other workspace's `package.json` and refuses to run a script whose files are absent only because they are not inputs, and the list names every workspace

#### Scenario: Resolution from copied files
- **WHEN** a workspace's script requires, from one of the workspace's own files, a workspace dependency, a `link:` directory, a package only the root depends on and a root file, and prints each one's real path
- **THEN** each resolves, and the workspace dependency's and the `link:` directory's real paths are inside the project root

#### Scenario: Cross-workspace type check
- **WHEN** a root script runs `tsc` with an `include` over two workspaces, one importing the other through its workspace dependency
- **THEN** it passes, with no file seen twice

#### Scenario: CI set by default
- **WHEN** a test runs a script that exits non-zero unless `CI` is `true`, once by default and once with `ci = False`
- **THEN** the first passes and the second fails

#### Scenario: Project root as checked out
- **WHEN** a root script lists the project root and prints Yarn's `injectEnvironmentFiles`
- **THEN** it lists no file the checkout lacks but `node_modules`, and `injectEnvironmentFiles` is empty

#### Scenario: Test protocol
- **WHEN** a script run as a test writes to `TEST_UNDECLARED_OUTPUTS_DIR` and needs `XML_OUTPUT_FILE`
- **THEN** the test passes and keeps what the script wrote

#### Scenario: Sharded and filtered test
- **WHEN** a script run as a test of two shards with `--test_filter` records `TESTBRIDGE_TEST_ONLY`, `TEST_SHARD_INDEX` and `TEST_TOTAL_SHARDS` and touches `TEST_SHARD_STATUS_FILE`
- **THEN** each shard passes and recorded the filter, its own index and the shard count

#### Scenario: Host configuration ignored
- **WHEN** a `.yarnrc.yml` above the project, one in the host's home and one above the output base set a registry and a plugin, and, for a test, `--test_env` sets `YARN_ENABLE_NETWORK=1` and `COREPACK_ROOT`
- **THEN** the script runs as without them

#### Scenario: Stale install state refused
- **WHEN** the install state does not match the lockfile
- **THEN** the run fails before Yarn runs, saying so

#### Scenario: Install state independent of the output base
- **WHEN** the same project is installed in two output bases
- **THEN** the install state the install repository exports is byte-identical

#### Scenario: Refused at analysis
- **WHEN** the script is not the workspace's, the rule is not in the workspace's directory, a declared output is `../x`, `node_modules/x` or a source's path, an extra input lies on a source or outside the project, or `env` sets `YARN_ENABLE_NETWORK`, `npm_package_name`, `XML_OUTPUT_FILE` or `TESTBRIDGE_TEST_ONLY`
- **THEN** analysis fails, naming what is wrong, while `env` setting `NPM_TOKEN`, which Yarn neither sets nor reads, is accepted

#### Scenario: Lockfile among sources refused
- **WHEN** the workspace target's sources include the project's `yarn.lock` or one in a workspace's directory, or a rule's extra input or declared output is named `yarn.lock`
- **THEN** the install or analysis refuses each, naming it, so no run sees a lockfile other than the one its state was checked against, nor a second project root

## MODIFIED Requirements

### Requirement: Declared support boundary

The documentation SHALL identify tested Bazel, Node.js, Yarn, and platform versions, SHALL state the oldest supported Bazel version, SHALL distinguish direct Yarn CLI execution, which carries no Bazel guarantees, from dependency installation through `yarn.install`, which fetches every registry package with a pinned integrity and lays them out as Bazel artifacts, and from package scripts run through `yarn_run` and `yarn_run_test`, SHALL state what each of these does not isolate, and SHALL state what installation does not yet cover: dependency build scripts, and the refused protocols.

#### Scenario: Consumer reads the usage guide
- **WHEN** a consumer follows the usage guide
- **THEN** it can identify the tested configuration and the oldest Bazel version the ruleset accepts, understands that arbitrary Yarn commands run through `yarn_binary` do not acquire Bazel caching, sandboxing, or dependency-installation guarantees, understands what `yarn.install` and the package-script rules guarantee and do not, and can find which project features installation does not yet support
