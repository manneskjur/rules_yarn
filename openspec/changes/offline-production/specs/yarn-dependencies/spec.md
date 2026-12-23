## ADDED Requirements

### Requirement: Offline production archive

The rules SHALL give the dependencies of chosen workspaces as a gzip-compressed tar archive of the paths, relative links and execute bits that Yarn's `node-modules` linker writes for the target platform.

#### Scenario: One target, several platforms

- GIVEN an install whose `supported_architectures` name several platforms, and a dependency with a native binary for each
- WHEN the archive is built for three of them through a transition
- THEN each archive holds its platform's binary, executable, and no other's
- AND each action takes the cache files of its platform, and of the others only those Yarn reads on every platform

#### Scenario: Two builds give the same bytes

- GIVEN two output bases that share no cache
- WHEN each builds the archive
- THEN the bytes are the same

#### Scenario: A source edit

- GIVEN a built archive
- WHEN a workspace's source changes and its manifest does not
- THEN no archive action runs

#### Scenario: One action for every configuration

- GIVEN `--experimental_output_paths=strip`, a sandboxed strategy and a disk cache
- WHEN the archive is built in one compilation mode and then another
- THEN the second comes from the cache

#### Scenario: Install scripts

- GIVEN a dependency with a `postinstall`, a root manifest whose `dependenciesMeta` asks Yarn to run it, and workspaces with install scripts of their own
- WHEN the archive is built
- THEN no script runs

#### Scenario: Something the lockfile or the pins do not hold

- GIVEN a dependency `yarn.lock` does not record, a cache file whose bytes it does not name, or a project plugin's request the pin file does not record
- WHEN the archive is built
- THEN it fails naming it, and no request leaves the action

#### Scenario: A manifest in place of the project's

- GIVEN a manifest that leaves dependencies out, and one that differs otherwise
- WHEN an archive is built with each
- THEN the first archive lacks what only those dependencies brought
- AND the second fails naming the file and the field

#### Scenario: A platform the archive cannot be for

- GIVEN a Linux target without `libc`, another with one, or a platform the install has no packages for
- WHEN the archive is analysed
- THEN it fails naming the platform and what to change
