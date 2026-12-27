## ADDED Requirements

### Requirement: An archive makes no package from its tarball

For an install with `production_cache`, the action that extracts a package SHALL also give its file of Yarn's cache, and a package that no installed tree holds SHALL have an action that gives that file alone. The action of `yarn_production_archive` SHALL take those files, hold each whose checksum `yarn.lock` records to it before Yarn starts, and fail at one that does not match. An archive SHALL need no toolchain that builds native packages.

#### Scenario: After the tree
- **WHEN** an archive is built in a configuration where the installed tree is built
- **THEN** no package it takes that the tree holds is made from its tarball again

#### Scenario: A patched package's original
- **WHEN** an archive needs a patched package
- **THEN** it takes a cache file of the original whose checksum is the one `yarn.lock` records, and is built

#### Scenario: A file that does not match
- **WHEN** a cache file given to the action is not the one `yarn.lock` records
- **THEN** the action fails naming it, Yarn is not started, and nothing is left of the cache

#### Scenario: Another configuration
- **WHEN** an archive is built in two configurations with `--experimental_output_paths=strip` and a cache
- **THEN** the second takes the archive, and each package's files, from the cache
