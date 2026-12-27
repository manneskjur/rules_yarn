## MODIFIED Requirements

### Requirement: Architectures

Installation SHALL include the platform-specific packages compatible with the architectures the install declaration names, with Yarn's meaning of `supportedArchitectures` — `os`, `cpu` and `libc` each a set of its own — and by default the host's. A target that holds a package Yarn left out SHALL fail when it is built for a platform the package is for, naming the package, the platform and `supported_architectures`; for a platform with no `os` or no `cpu` constraint that Node.js has a name for, it SHALL fail too, naming the platform and the constraint; a target that holds none SHALL build. Where the install has a libc for Linux, named or the host's, a package left out for its libc alone SHALL fail nothing, since no Bazel platform says a libc; where it has none, a package for Linux on any libc SHALL fail such a target.

#### Scenario: Default architecture
- **WHEN** a consumer installs a project depending on a package with per-platform optional dependencies without naming architectures
- **THEN** the installed tree holds the host's package and not another platform's

#### Scenario: Named architectures
- **WHEN** the install declaration names two operating systems and two CPUs
- **THEN** the installed tree holds the packages for all four combinations, and none for an operating system or CPU it did not name

#### Scenario: A platform the install does not name
- **WHEN** a consumer builds, for an operating system and CPU the install does not name, a dependency that has an optional package for them
- **THEN** the build fails, naming the package, the platform and `supported_architectures`

#### Scenario: No package for the platform
- **WHEN** a consumer builds, for an operating system and CPU the install does not name, a dependency that has no package for them
- **THEN** the build succeeds

#### Scenario: Another libc
- **WHEN** the install names one libc and a package was left out for being for the other
- **THEN** no target fails for it

#### Scenario: No libc
- **WHEN** the install names Linux with no libc, and a consumer builds for Linux a dependency with an optional package for each libc
- **THEN** the build fails, saying to name the libc

#### Scenario: A package that excludes one of the named platforms
- **WHEN** the install names macOS and Linux, and a consumer builds for macOS a dependency with an optional package whose `os` is `!linux`
- **THEN** the build fails, saying that no install for both has the package

#### Scenario: A platform that cannot be named
- **WHEN** a consumer builds, for a platform with no `os` or no `cpu` constraint, a dependency that holds a package Yarn left out
- **THEN** the build fails, naming the platform and the constraint it lacks
