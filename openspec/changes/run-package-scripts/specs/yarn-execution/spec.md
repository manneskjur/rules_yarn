## ADDED Requirements

### Requirement: Package scripts

The ruleset SHALL run a workspace's `package.json` script, as an action whose declared outputs are what the script writes under the workspace, or as a test whose status is the script's exit status, through the Yarn the install selected (`yarn run <script> <args>`), with the workspace's target and declared extra inputs as the only inputs. The script SHALL run with no network, with Yarn's home, temporary, cache and global folders inside the action's scratch space, and with no Yarn configuration but what the run writes and what the install carries. A script the workspace's `package.json` does not have, a target that is not a workspace's, or an output path that leaves the workspace SHALL be refused before the script runs, naming it.

#### Scenario: Script as an action
- **WHEN** a workspace's script writes a directory and its rule declares that directory
- **THEN** building the rule gives that directory with what the script wrote

#### Scenario: Script as a test
- **WHEN** a test runs a workspace's script that exits non-zero
- **THEN** the test fails, with the script's output in its log

#### Scenario: Yarn's environment
- **WHEN** a script prints `npm_package_name` and `npm_lifecycle_event`, runs a binary of a dependency, and runs `yarn --version`
- **THEN** it prints the workspace's name and the script's name, the binary runs, and the version is the install's Yarn

#### Scenario: Resolution from copied files
- **WHEN** a workspace's script requires, from one of the workspace's own files, a workspace dependency, a `link:` directory, a package only the root depends on and a root file
- **THEN** each resolves

#### Scenario: Root script
- **WHEN** a script of the root workspace runs a binary of the root's dependency over root files
- **THEN** it runs, and what it writes is the rule's output

#### Scenario: Host configuration ignored
- **WHEN** a `.yarnrc.yml` above the project and one in the host's home set a registry and a plugin
- **THEN** the script runs as without them

#### Scenario: Refused before running
- **WHEN** the script is not in the workspace's `package.json`, the target is not a workspace's, or a declared output is `../x` or absolute
- **THEN** the build fails before Yarn runs, naming what is wrong

## MODIFIED Requirements

### Requirement: Declared support boundary

The documentation SHALL identify tested Bazel, Node.js, Yarn, and platform versions, SHALL state the oldest supported Bazel version, SHALL distinguish direct Yarn CLI execution, which carries no Bazel guarantees, from dependency installation through `yarn.install`, which fetches every registry package with a pinned integrity and lays them out as Bazel artifacts, and from package scripts run through `yarn_run` and `yarn_run_test`, which run only over declared inputs, and SHALL state what installation does not yet cover: dependency build scripts, and the refused protocols.

#### Scenario: Consumer reads the usage guide
- **WHEN** a consumer follows the usage guide
- **THEN** it can identify the tested configuration and the oldest Bazel version the ruleset accepts, understands that arbitrary Yarn commands run through `yarn_binary` do not acquire Bazel caching, sandboxing, or dependency-installation guarantees, understands what `yarn.install` and the package-script rules guarantee, and can find which project features installation does not yet support
