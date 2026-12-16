## MODIFIED Requirements

### Requirement: Package scripts

The ruleset SHALL run a workspace's own `package.json` script, as an action whose declared outputs are what the script writes at their project paths, or as a test whose status is the script's exit status, through the Yarn the install selected, as `yarn run <script> <args>` runs it (`scriptUtils.executeWorkspaceScript`), in a project root that holds every workspace's `package.json`, copies of the files of every workspace the run's workspace reaches, and the links Yarn writes into the project, with the installed store as its only link out, and no other file the checkout lacks, and no `yarn.lock` but the root's; a test's script SHALL have, when Bazel sets them, the test-specific variables of the Test Encyclopedia's initial conditions that do not name the runfiles tree or the test's temporary directory: `XML_OUTPUT_FILE`, `TEST_UNDECLARED_OUTPUTS_DIR`, `TEST_UNDECLARED_OUTPUTS_ANNOTATIONS_DIR`, `TEST_WARNINGS_OUTPUT_FILE`, `TEST_INFRASTRUCTURE_FAILURE_FILE`, `TEST_LOGSPLITTER_OUTPUT_FILE`, `TEST_PREMATURE_EXIT_FILE`, `TEST_SHARD_INDEX`, `TEST_TOTAL_SHARDS`, `TEST_SHARD_STATUS_FILE`, `TESTBRIDGE_TEST_ONLY`, `TEST_RUN_NUMBER`, `TEST_RANDOM_SEED`, `TEST_TARGET`, `TEST_SIZE`, `TEST_TIMEOUT` and `BAZEL_TEST`. Its environment SHALL be built from nothing: Yarn's settings fixed by the ruleset, with the network disabled in Yarn and the action tagged `block-network`, home, temporary, cache and global folders inside the action's scratch space, no Yarn configuration but what the run writes and what the install carries, and `CI` set unless the rule says otherwise. The run SHALL carry, check or relocate no install state of Yarn's, and SHALL write none in the project root. A script the workspace does not have, a rule outside the workspace's directory, a declared output that leaves the workspace, overlaps a source, an extra input or another output, or names `node_modules`, `package.json` or `yarn.lock` at any depth, and an environment variable the ruleset fixes SHALL be refused at analysis, naming it.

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

#### Scenario: Refused at analysis
- **WHEN** the script is not the workspace's, the rule is not in the workspace's directory, a declared output is `../x`, `node_modules/x` or a source's path, an extra input lies on a source or outside the project, or `env` sets `YARN_ENABLE_NETWORK`, `npm_package_name`, `XML_OUTPUT_FILE` or `TESTBRIDGE_TEST_ONLY`
- **THEN** analysis fails, naming what is wrong, while `env` setting `NPM_TOKEN`, which Yarn neither sets nor reads, is accepted

#### Scenario: Lockfile among sources refused
- **WHEN** the workspace target's sources include the project's `yarn.lock` or one in a workspace's directory, or a rule's extra input or declared output is named `yarn.lock`
- **THEN** the install or analysis refuses each, naming it, so no run sees a lockfile other than the one the install laid its tree out from, nor a second project root

## ADDED Requirements

### Requirement: Package scripts find installed packages in the tree

A package-script run SHALL find each installed package, for the script's environment and the binaries it may call, through a Yarn linker of the ruleset's own, registered by a plugin through the API Yarn publishes to plugins and selected by `nodeLinker`, that reads the `node_modules` tree the install laid out: a workspace, a peer instance of one included, at the workspace's directory, and any other package at the target of the link the pnpm linker wrote for it in the directory of a dependent's links, looked for nowhere else, so that each package gets the copy Yarn's pnpm linker gives it in the run's tree, which holds the links of only the workspaces the run reaches. The owner of a location SHALL be the one the pnpm linker gives. The project SHALL be resolved from the lockfile the install laid the tree out from, with no install state. A package Yarn asks for that the tree does not hold SHALL fail the run, naming it. A Yarn a script runs SHALL use the same linker, SHALL refuse to install before it resolves anything, and SHALL write the install state it makes outside the project root.

#### Scenario: Same as Yarn's own run
- **WHEN** a script prints its environment, the binaries Yarn put on its `PATH` with the command each runs, and its arguments, or exits non-zero after writing to both streams, in a project with an `npm:` alias, platform packages the architectures disable but one, a package instantiated once per peer set, workspaces with binaries and a `link:` directory, on the installed tree and on a tree holding the links of only the workspaces the script's workspace reaches
- **THEN** each output and status is what the selected Yarn's own `yarn run` gives on the same project as Yarn installed it, install state and all, but for `nodeLinker`, which the script sees as the run's linker

#### Scenario: A version beside an unreached workspace's
- **WHEN** the root depends on version 2 of a package with a binary, and two workspaces on version 1, one reached by no other, and the other's script runs the binary in a tree without the first's links
- **THEN** it runs version 1

#### Scenario: Workspace with peers
- **WHEN** a workspace with a peer dependency, which Yarn instantiates once per dependent, has a binary, and a dependent's script runs it
- **THEN** the binary runs from the workspace's directory, where Yarn's own pnpm linker gives a path in Yarn's virtual filesystem that the binary's wrapper cannot open

#### Scenario: Owner of a location
- **WHEN** the linker is asked which package owns workspaces, a `link:` directory, links, store packages and files in them, with and without a trailing slash, and a store package the run does not reach
- **THEN** each answer is the pnpm linker's with its record, and null for the store package the run does not reach

#### Scenario: Package missing from the tree
- **WHEN** a dependency with a binary is missing from the tree, also with a directory of its name above the project root
- **THEN** the run fails, naming the package, and a missing platform package with no binary does not stop it

#### Scenario: Nested Yarn
- **WHEN** a root script runs `yarn run` of another root script, then lists the project root
- **THEN** the nested script runs and the root holds no file the checkout lacks but `node_modules`

#### Scenario: No install
- **WHEN** a script's Yarn is asked to install in a run's tree
- **THEN** it refuses before resolving anything, saying the run's plugin is loaded
