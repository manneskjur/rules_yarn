## ADDED Requirements

### Requirement: Inputs at a chosen project path

A package-script run SHALL take a file or a directory given by any target, of any package or repository, and hold it, writable, at the project path the consumer names for it, whether or not the checkout has that path and whichever workspace it is in

#### Scenario: A dependency's build output
- **WHEN** a run places a directory another package's target built at `<dependency>/dist`, and its script imports a file of it through the dependency's name
- **THEN** the script gets what the directory holds

#### Scenario: A new directory at the project's root
- **WHEN** a run places a directory at a root path the checkout does not have
- **THEN** the script finds it there

#### Scenario: A file from another repository
- **WHEN** a run places a file of another repository inside its workspace
- **THEN** the script reads it there

#### Scenario: Action and test alike
- **WHEN** the same inputs are placed in an action and in a test
- **THEN** both scripts find them at the same paths

#### Scenario: A source directory and a file in it
- **WHEN** a test places a source directory at one path and a file of that directory at another
- **THEN** the script finds each at its own path

#### Scenario: Refused at analysis
- **WHEN** a placed path is empty, absolute, not normalized, leaves the project, is under `node_modules` or `.yarn` or names `yarn.lock`, each name in any case, or overlaps a file of the workspace's target, another input or a declared output, the names compared in any case, or its target gives no file or more than one, or, in a test, two inputs that are not both source files overlap in its runfiles, in any case, as one file built in two configurations does
- **THEN** analysis fails, naming the target and the path

#### Scenario: Refused when the script runs
- **WHEN** an extra input's path is one the file system takes for another file of the project or for one inside another input or a `node_modules` directory, or leads out of the project through a link, or an output exists before the script starts or is, to the file system, inside an input directory
- **THEN** the run fails before the script starts, naming the path, and writes nothing outside the project

#### Scenario: Outputs that are one path to the file system
- **WHEN** two declared outputs are one path to the file system, or one is inside the other
- **THEN** the run fails after the script, naming both

#### Scenario: Names the checkout tells apart
- **WHEN** two checked-out files at their own paths, or two workspaces, differ only in case
- **THEN** analysis takes each for itself
