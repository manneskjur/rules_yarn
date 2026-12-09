## ADDED Requirements

### Requirement: Reproducible install repository

When the install succeeds and its declaration names `os`, `cpu` and `libc` in `supported_architectures`, none of them `current`, the install repository SHALL declare itself reproducible, its contents SHALL depend only on its declaration, the listed files, the selected Yarn and Node.js, and the host's OS and architecture, and they SHALL hold no absolute path. Otherwise it SHALL NOT declare itself reproducible.

#### Scenario: Two output bases and two project paths
- **WHEN** one project at two paths is fetched in two output bases with the repository contents cache disabled
- **THEN** the two install repositories are byte-identical, links compared by target

#### Scenario: No absolute path
- **WHEN** the install repository's files and link targets are scanned for the output base, the project root and the user's home directory
- **THEN** none is found

#### Scenario: Fresh output base, caches warm
- **WHEN** a fresh output base shares the repository cache and disk cache of an earlier build of the same project
- **THEN** fetching the install repository does not run Yarn, and building `@npm//:packages/a/production` executes no action

#### Scenario: Implicit architectures
- **WHEN** the declaration omits `supported_architectures`, omits one of its keys, or names `current`
- **THEN** the install repository is not kept in the repository contents cache and a fresh output base runs Yarn

#### Scenario: Failed install
- **WHEN** the install fails
- **THEN** the install repository is not kept in the repository contents cache

#### Scenario: Another host
- **WHEN** a host with a different OS or architecture shares the repository cache
- **THEN** it does not reuse the other host's install repository

## MODIFIED Requirements

### Requirement: Refetch on change

The installation SHALL be repeated when an input of the install declaration changes — a listed file, an attribute, the selected Yarn or Node.js — and SHALL NOT be repeated otherwise while Bazel's caches are intact.

#### Scenario: Lockfile changed
- **WHEN** the lockfile and pin file change between two builds
- **THEN** the second build installs again and sees the new versions

#### Scenario: Nothing changed
- **WHEN** a second build runs with no input changed
- **THEN** nothing is fetched or installed again

#### Scenario: Project moved
- **WHEN** a reproducible install's project is checked out at another path with the same content and built in a fresh output base sharing the repository cache
- **THEN** nothing is installed again
