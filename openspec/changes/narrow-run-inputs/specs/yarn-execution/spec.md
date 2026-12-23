## MODIFIED Requirements

### Requirement: Package scripts

The ruleset SHALL run a workspace's own `package.json` script, as an action whose declared outputs are what the script writes at their project paths, or as a test whose status is the script's exit status, through the Yarn the install selected, as `yarn run <script> <args>` runs it (`scriptUtils.executeWorkspaceScript`), in a project root that holds every workspace's `package.json` and the project's `yarn.lock`, or, where the rule asks for the reached workspaces alone and the run's workspace holds no other, the `package.json` of those and a `yarn.lock` holding exactly the entries of the project's that they resolve to, as the install's Yarn writes them; copies of the files of every workspace the run's workspace reaches, and the links Yarn writes into the project, with the installed store as its only link out, and no other file the checkout lacks, and no `yarn.lock` but the root's; a test's script SHALL have, when Bazel sets them, the test-specific variables of the Test Encyclopedia's initial conditions that do not name the runfiles tree or the test's temporary directory: `XML_OUTPUT_FILE`, `TEST_UNDECLARED_OUTPUTS_DIR`, `TEST_UNDECLARED_OUTPUTS_ANNOTATIONS_DIR`, `TEST_WARNINGS_OUTPUT_FILE`, `TEST_INFRASTRUCTURE_FAILURE_FILE`, `TEST_LOGSPLITTER_OUTPUT_FILE`, `TEST_PREMATURE_EXIT_FILE`, `TEST_SHARD_INDEX`, `TEST_TOTAL_SHARDS`, `TEST_SHARD_STATUS_FILE`, `TESTBRIDGE_TEST_ONLY`, `TEST_RUN_NUMBER`, `TEST_RANDOM_SEED`, `TEST_TARGET`, `TEST_SIZE`, `TEST_TIMEOUT` and `BAZEL_TEST`. Its environment SHALL be built from nothing: Yarn's settings fixed by the ruleset, with the network disabled in Yarn and the action tagged `block-network`, home, temporary, cache and global folders inside the action's scratch space, no Yarn configuration but what the run writes and what the install carries, and `CI` set unless the rule says otherwise. The run SHALL carry, check or relocate no install state of Yarn's, and SHALL write none in the project root. A script the workspace does not have, a rule outside the workspace's directory, a declared output that leaves the workspace, overlaps a source, an extra input or another output, or names `node_modules`, `package.json` or `yarn.lock` at any depth, and an environment variable the ruleset fixes SHALL be refused at analysis, naming it. The workspaces a workspace reaches SHALL be itself, the root, every workspace whose directory encloses one it reaches or whose `workspaces` declares one, every workspace it or a package it reaches depends on, and every workspace holding a `link:` directory one of those links. A run without every workspace's `package.json` SHALL NOT run again for a change to another workspace, or to the resolution of a package only other workspaces depend on, unless Yarn installs a package the run reaches in another directory for it, as it may a package with peer dependencies that several workspaces share, or Bazel itself records every package version in a test's runfiles, as Bazel 8 does. A run SHALL have every workspace's `package.json` and the project's whole `yarn.lock` unless its rule asks for the reached workspaces alone, and a run of a workspace whose directory holds another workspace's, the root included, SHALL have them whatever its rule asks. In a run of the reached workspaces alone, the Yarn a script starts with the run's own home folder SHALL refuse `constraints` and its subcommands, `dedupe`, `explain peer-requirements`, `why`, `version check`, `workspaces foreach` and `workspaces list`, and `info`, `npm audit`, `version` and `version apply` with `--all`, in the run's own project and in one with its root `package.json` or its `yarn.lock`, naming the command and the attribute, and the run SHALL then fail, whatever the script's own exit status. An extra input at the `package.json` of a workspace the run's project leaves out SHALL be refused at analysis, naming the attribute.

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
- **THEN** Yarn finds the other workspace's `package.json` and runs its script, which fails if it needs that workspace's files, and the list names every workspace

#### Scenario: Workspace that holds others
- **WHEN** a script of the root, or of a workspace whose directory holds another's, runs `yarn workspaces list` and prints its `yarn.lock`, in a rule that asks for the reached workspaces alone or in one that does not
- **THEN** the list names every workspace, and the lockfile is the project's

#### Scenario: Another workspace left out
- **WHEN** a script of a workspace that holds no other runs `yarn workspace <other> run <script>` for a workspace it does not reach, in a rule that asks for the reached workspaces alone
- **THEN** Yarn finds no such workspace

#### Scenario: Workspaces a run reaches
- **WHEN** a workspace that holds no other depends on a second, which depends on a third and on a patched package, and links a directory of a fourth, and its script lists the project's `package.json` files and prints its `yarn.lock`, in a rule that asks for the reached workspaces alone
- **THEN** the list names those four and the root, and no other; and the lockfile holds the patched package and the one it is a patch of, and no package only another workspace depends on

#### Scenario: Change to another workspace
- **WHEN** a workspace that a run of the reached workspaces alone does not have has its `package.json` edited, or takes another version of a package only it depends on, or is added, and shares with the run's workspaces no package that has peer dependencies
- **THEN** the run is not executed again, but for a test on Bazel 8, which records every package version

#### Scenario: Change to a reached workspace's dependency
- **WHEN** a workspace a run reaches takes another version of a package
- **THEN** the run is executed again, with that version

#### Scenario: Another workspace's manifest as an extra input
- **WHEN** a rule that asks for the reached workspaces alone names as an extra input the `package.json` of another
- **THEN** analysis fails, naming the file and the attribute

#### Scenario: Every workspace by default
- **WHEN** a script of a workspace that holds no other runs `yarn constraints`, in a rule that asks for nothing, and a workspace it does not reach breaks a constraint
- **THEN** it fails, naming that workspace

#### Scenario: A command that looks through the whole project
- **WHEN** a script runs `yarn constraints`, `yarn dedupe --check`, `yarn workspaces list`, `yarn workspaces foreach --all` or `yarn info --all` in a run that has the reached workspaces alone
- **THEN** Yarn refuses the command, naming it and the attribute, and the run fails, also where the script pipes the command into another and exits 0

#### Scenario: A project a script makes
- **WHEN** a script of a run of the reached workspaces alone makes a project of its own and runs `yarn workspaces list` in it
- **THEN** Yarn lists that project's workspaces, and the run does not fail for it

#### Scenario: A script with a colon in its name
- **WHEN** a script runs `yarn run <name>` with a name that holds a colon and that only one workspace defines, one that needs no packages and that the script's own does not reach
- **THEN** Yarn runs that workspace's script by default, and fails in a run of the reached workspaces alone

#### Scenario: Workspace declared by another
- **WHEN** a workspace depends on one that only a third, which does not hold it, names in its `workspaces`, and its script runs in a rule that asks for the reached workspaces alone
- **THEN** the project has all three and the root, and the dependency resolves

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
