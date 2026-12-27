## ADDED Requirements

### Requirement: Package scripts on Windows

`yarn_run` SHALL run a script on Windows as on Linux and macOS, with the installed packages, links and executables of its workspace, in an environment that holds nothing of the host's but where its system is. A rule that does not run on Windows SHALL still be analysed there, for an executor of another platform. `yarn_declarations` and `yarn_production_archive` SHALL declare that they run on Linux and macOS, so that Bazel chooses their executor by it. The documentation SHALL say which rules run on Windows.

#### Scenario: Links that Bazel wrote with another target
- **WHEN** a link among a script's installed packages has an absolute target on disk, as Bazel writes it on Windows
- **THEN** the script finds the link leading to the project's own copy of what it names

#### Scenario: A variable Windows fixes
- **WHEN** `env` sets, in any case, a variable the run sets on Windows alone, such as `TEMP`
- **THEN** the run fails on Windows, naming it, and the script has it on other hosts

#### Scenario: A fixed variable in another case
- **WHEN** `env` sets a variable whose name differs only in case from one the run, Yarn or the test protocol sets, such as `node_options`, or `ci` with `ci = False`
- **THEN** the run fails on Windows, naming it, and the script has it on other hosts

#### Scenario: A path Windows takes for another
- **WHEN** `placed`, an extra input or an output has a project path that holds `\` or `:`, or a name ending in a dot or a space, such as `assets\..\config.json`
- **THEN** the run fails on Windows, naming the path, before anything is written there

#### Scenario: No right to create symbolic links
- **WHEN** a script runs on Windows under an account that may not create symbolic links, and its workspace has `.bin` entries
- **THEN** the run fails, naming the link and how the right is given

#### Scenario: An executor of Windows before another
- **WHEN** a `yarn_declarations` or a `yarn_production_archive` is built with an execution platform of Windows registered before one of Linux or macOS
- **THEN** its actions run on the latter

#### Scenario: No executor but Windows
- **WHEN** a `yarn_declarations` or a `yarn_production_archive` is built with no execution platform but Windows
- **THEN** analysis fails, saying where it runs
