## ADDED Requirements

### Requirement: Reproducible install repository

The install declaration SHALL be given the host it is fetched on, its system, CPU, on Linux its libc, and whether the filesystem of its output base tells names apart by case, and the install SHALL be for the host it runs on whatever it is given. When the install succeeds, the host given is the host the install ran on, case sensitivity included, and it determines everything `current` in `supported_architectures` resolves to, the install repository SHALL declare itself reproducible; otherwise it SHALL NOT. Its contents SHALL depend only on the install declaration (the host included), the listed files, the selected Yarn bundle and Node.js, and the fork's bsdtar, YAML parser and install programs, and SHALL hold no absolute path.

#### Scenario: Two output bases and two project paths
- **WHEN** one project at two paths is fetched in two output bases with the repository contents cache disabled
- **THEN** the two install repositories are byte-identical, links compared by target

#### Scenario: No absolute path
- **WHEN** the install repository's files and link targets are scanned for the output bases, the output user root, the repository cache, Bazel's install base, the test's working directory, the project paths, and the real path of each
- **THEN** none is found

#### Scenario: Fresh output base, caches warm
- **WHEN** a fresh output base shares the repository cache and disk cache of an earlier build of the same project
- **THEN** fetching the install repository runs nothing: the repository is the cached contents and the cache gains no candidate; and building the install's targets has every spawn a disk-cache hit

#### Scenario: Architectures left to the host
- **WHEN** the declaration omits `supported_architectures` or names `current`, on macOS or on Linux with a libc the host determines
- **THEN** the install repository is kept in the repository contents cache

#### Scenario: Libc the host does not determine
- **WHEN** on Linux the host's libc cannot be determined and `libc` is `current` or not given
- **THEN** the install repository is not kept in the repository contents cache

#### Scenario: Failed install
- **WHEN** the install fails
- **THEN** the install repository is not kept in the repository contents cache

#### Scenario: Another host
- **WHEN** the install repository is defined
- **THEN** the host it is given is among its attributes, so that a host with a different system, CPU, libc or filesystem case sensitivity does not reuse it

#### Scenario: Host that does not match
- **WHEN** the host given differs from the host the install runs on, as in an output base kept across a change of the host's libc
- **THEN** the install is for the host it runs on and the install repository is not kept in the repository contents cache

## MODIFIED Requirements

### Requirement: Refetch on change

The installation SHALL be repeated when an input of the install declaration changes — a listed file, an attribute, the selected Yarn or Node.js — and SHALL NOT be repeated otherwise while Bazel's caches are intact.

#### Scenario: Lockfile changed
- **WHEN** the lockfile and pin file change between two builds
- **THEN** the second build installs again and sees the new versions

#### Scenario: Nothing changed
- **WHEN** a second build runs with no input changed
- **THEN** nothing is fetched or installed again

#### Scenario: Yarn distribution overridden
- **WHEN** the Yarn distribution's repository is overridden with another bundle and nothing else changes
- **THEN** the install runs again with the new bundle

#### Scenario: Project moved
- **WHEN** a reproducible install's project is checked out at another path with the same content and built in a fresh output base sharing the repository cache
- **THEN** nothing is installed again
