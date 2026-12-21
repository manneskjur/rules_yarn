## ADDED Requirements

### Requirement: Offline production archive

The rules SHALL produce a platform-specific gzip-compressed tar archive of the dependency paths, relative links, and executable bits written by Yarn's node-modules linker.

#### Scenario: Reconstruct a focused workspace offline

- GIVEN a pinned Yarn bundle and the inputs of a locked project
- WHEN Bazel runs the production action twice without networking
- THEN both archives contain the same bytes, including Yarn's workspace links
- AND the action inputs exclude ordinary workspace source files

#### Scenario: Bound Yarn's package preparation concurrency

- GIVEN a project declares its `pnpmInstallConcurrency` and `taskPoolConcurrency` in `.yarnrc.yml`
- WHEN the install repository prepares the locked project
- THEN Yarn uses those settings while preparing the locked package cache and layout

#### Scenario: A shared install includes a Linux-only native build

- GIVEN a locked install with an explicitly named native package
- WHEN a macOS action needs only dependencies outside that package's closure
- THEN Bazel can build the requested pure dependencies
- AND a target requiring the native artifact fails with the package name and supported platform

#### Scenario: Use a declared GNU Make release for a native build

- GIVEN an install that requests a native addon for a supported Linux architecture
- WHEN Bazel prepares its native build inputs
- THEN GNU Make is extracted from an integrity-pinned binary package
- AND no compilation of GNU Make or Autoconf is part of the build graph
