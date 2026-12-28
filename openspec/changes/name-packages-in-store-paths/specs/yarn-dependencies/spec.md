## ADDED Requirements

### Requirement: Package names in store paths
Each installed package that is not a workspace or a `link:` directory SHALL be at `node_modules/.store/<key>/node_modules/<name>`, `<key>` being the name Yarn's `pnpm` linker gives its store directory, with the links to its dependencies in that same `node_modules` and no link to itself. A package that depends on another package under its own name, such as another version of itself, SHALL be at `node_modules/.store/<key>/package` instead. Which packages do SHALL follow from the project's resolution alone, and no option SHALL change it. A package Yarn puts outside a directory of `node_modules/.store` SHALL fail the fetch, naming it. A package's files SHALL be read where Yarn put them, not through a link.

#### Scenario: Paths
- **WHEN** a project is installed
- **THEN** each package's path ends in `node_modules/<name>`, but that of a package that depends on another package under its own name, and no link leads a package to itself

#### Scenario: A tool that patches packages by name
- **WHEN** a script hooks a package, scoped or not, with `require-in-the-middle`, its internal files included
- **THEN** the hook is called for the internal file with the package's name in its path, and what it patches is what the package uses

#### Scenario: A package that asks for itself
- **WHEN** a package requires itself by its name, through its `exports` or by a plain path
- **THEN** it gets its own files

#### Scenario: A package that depends on another by its own name
- **WHEN** a package that depends on another version of itself, or on a different package by an alias that is its own name, requires its own name, and its own files by path
- **THEN** it gets the other package by the name and its own files by path, and its dependent reaches its files by path too

#### Scenario: Peers and patches
- **WHEN** two dependents give a package different peers, and another package is patched
- **THEN** each instance has its dependent's peer, and the patched package has its patch and its dependencies

#### Scenario: An undeclared dependency
- **WHEN** the project or a package requires a package it does not declare, which is in the store for others
- **THEN** it is not found
