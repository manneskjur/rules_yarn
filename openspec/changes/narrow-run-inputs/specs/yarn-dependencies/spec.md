## ADDED Requirements

### Requirement: Actions named by what they make

An action that extracts or unpacks an installed package, or copies a workspace's files, SHALL have inputs and outputs whose names depend on that package or workspace alone, so that installing another package or adding another workspace runs none of them again, unless Yarn gives the package another directory for it.

#### Scenario: Another version of a package
- **WHEN** a project's targets are built, one package takes another version, which moves no package with peer dependencies, and they are built again
- **THEN** only that version is extracted

#### Scenario: Workspace added
- **WHEN** a project's targets are built, a workspace with a package of its own is added, sharing no package with peer dependencies, and they are built again
- **THEN** only that package is extracted and only that workspace's files are copied
