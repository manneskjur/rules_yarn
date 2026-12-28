## ADDED Requirements

### Requirement: Installed packages are not looked up one by one
Preparing a run of a workspace's script, or a compilation of its declarations, SHALL make no file system request for each installed package, or link between them, it is given; SHALL refuse a package whose path is not its place in a store, and packages in more than one store.

#### Scenario: More installed packages
- **WHEN** a run is given a hundred installed packages and the links between them instead of one, with the same files and links of its own
- **THEN** preparing its project makes the same file system requests

#### Scenario: Package outside the store
- **WHEN** a listed package is at a path that is not its place in a store, or in another store than the rest
- **THEN** the run is refused, naming the package

#### Scenario: Absent package
- **WHEN** a listed package is not there and the script requires it
- **THEN** the script fails, and the error names the package
