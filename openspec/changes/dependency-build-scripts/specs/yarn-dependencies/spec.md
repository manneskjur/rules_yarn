## ADDED Requirements

### Requirement: Native builds

Installation SHALL build the native module of each package the install declaration names for building, by running that package's locked node-gyp in a network-blocked action whose Python, make, C/C++ toolchain and Node.js headers all come from Bazel, and SHALL NOT run the package's own install scripts. The built package SHALL replace the package's store directory for everything that depends on it, and SHALL hold the built modules and none of the build's intermediates. Packages not named SHALL be laid out as without the declaration. A named package that is not installed, has no `binding.gyp`, or has no locked `node-gyp` dependency SHALL be refused before installing, naming it.

#### Scenario: Named package builds
- **WHEN** the install names `better-sqlite3` for building on Linux, with a C/C++ toolchain registered
- **THEN** a test that requires `better-sqlite3` from the installed tree opens an in-memory database and runs a query

#### Scenario: Install script not run
- **WHEN** a named package's install script would do something other than node-gyp
- **THEN** that step does not happen, and the build runs only node-gyp

#### Scenario: Only modules kept
- **WHEN** a named package has been built
- **THEN** its store directory holds `build/Release/*.node` and no object file, `Makefile` or `config.gypi`

#### Scenario: Reproducible module
- **WHEN** a named package is built in two output bases
- **THEN** the built modules are byte for byte the same

#### Scenario: Nothing named
- **WHEN** the install names no package for building
- **THEN** the installed tree is the same as before the requirement, and no C/C++ or Python toolchain is resolved

#### Scenario: Named package that cannot be built
- **WHEN** a name given for building matches no installed package, or a package without `binding.gyp`, or one whose lockfile entry has no `node-gyp` dependency
- **THEN** fetching fails and names the package and the reason
