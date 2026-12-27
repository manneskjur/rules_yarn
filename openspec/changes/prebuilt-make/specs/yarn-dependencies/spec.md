## MODIFIED Requirements

### Requirement: Native builds

On Linux, installation SHALL build the native module of each package the install declaration names for building, by running that package's locked node-gyp in an action whose Python, make, C/C++ toolchain and Node.js headers all come from Bazel, and SHALL NOT run the package's own lifecycle scripts. The built package SHALL replace the package's store directory for every target that holds it, and SHALL keep what gyp produced in `build/Release` without its object files, dependency files or Makefiles. A named package that is not installed, is a workspace or a `link:` directory, has no locked `node-gyp` dependency, has no `binding.gyp`, or has a lifecycle script other than none, `node-gyp rebuild` or `prebuild-install || node-gyp rebuild` (with `--release` the only node-gyp flag) SHALL be refused, naming it and the reason. The action SHALL run on an execution platform of the target platform's operating system and CPU. Its make SHALL be the one of the toolchain registered for that platform: the ruleset's own, a pinned GNU make for glibc, or a consumer's, both for node-gyp and for a command of the package's that names only `make`. The install SHALL build no make. Where none is registered, a target that holds a named package SHALL fail when it is built, naming the package, the target platform and what to do. Where the target platform is not Linux on x86_64 or aarch64, a target that holds a named package SHALL be incompatible with it, so that Bazel skips it and what depends on it. Either way, a target that holds none SHALL build. With no package named, the install SHALL resolve no C/C++ or Python toolchain.

#### Scenario: Named package builds
- **WHEN** the install names `better-sqlite3` for building on Linux, with a C/C++ toolchain registered
- **THEN** a test that requires `better-sqlite3` from the installed tree opens an in-memory database and runs a query

#### Scenario: Install script not run
- **WHEN** a named package's install script is `prebuild-install || node-gyp rebuild` and `prebuild-install` would leave a mark
- **THEN** no mark is left, and node-gyp ran with `rebuild`

#### Scenario: Only products kept
- **WHEN** a named package has been built
- **THEN** its store directory holds the module node-gyp put in `build/Release`, and no object file, static library, dependency file, `Makefile` or `config.gypi`

#### Scenario: Every target holds the built package
- **WHEN** a named package is a direct dependency, and another package depends on it
- **THEN** the direct dependency's target and `:node_modules` both hold the built package, and neither holds the unbuilt one

#### Scenario: Every installed version built
- **WHEN** two versions of a named package are installed, one of them patched
- **THEN** both are built

#### Scenario: Build failure
- **WHEN** node-gyp fails for a named package
- **THEN** the build fails, naming the package

#### Scenario: Reproducible module
- **WHEN** a named package is built in two output bases
- **THEN** the built modules are byte for byte the same

#### Scenario: Nothing named
- **WHEN** the install names no package for building
- **THEN** the generated install uses the rule it used before, and building `:node_modules` fetches no Python runtime and configures no C/C++ toolchain

#### Scenario: No build for the target platform
- **WHEN** an install names a package for building, the target platform is not Linux, or is Linux on a CPU no package is built for, and a wildcard has targets that reach the package and targets that do not
- **THEN** Bazel skips the first and builds the second

#### Scenario: Skipped target asked for by name
- **WHEN** one of the skipped targets is asked for by name
- **THEN** Bazel refuses it, naming the install's target it is incompatible through

#### Scenario: Native package of one workspace
- **WHEN** one workspace alone depends on a named package, and the root does not
- **THEN** the targets of that workspace and of those that reach it are skipped, and the other workspaces' are built

#### Scenario: Linux target with nowhere to build
- **WHEN** the target platform is Linux on another CPU than the host's, no execution platform of that CPU is registered, and a dependency that does not reach a named package is built, and one that does
- **THEN** the first builds, and the second fails, naming the package and the target platform and saying where it can be built

#### Scenario: Linux executor without Python
- **WHEN** the target platform is Linux and the only Linux execution platform of its CPU has no Python toolchain, and a dependency that does not reach a named package is built, and one that does
- **THEN** the first builds, and the second fails, naming the package and the target platform and saying that a Python toolchain is needed, also when a platform registered before it has one

#### Scenario: Linux executor among others
- **WHEN** a macOS execution platform and one of Linux on another CPU are registered before one of the target platform's
- **THEN** the node-gyp action's execution platform is the target platform's, and it runs that platform's Node.js

#### Scenario: Named package that cannot be built
- **WHEN** a name given for building matches no installed package, or a workspace, or a `link:` directory, or a package without a locked `node-gyp`, without `binding.gyp`, or with a lifecycle script that does more than node-gyp
- **THEN** fetching fails, naming the package and the reason

#### Scenario: Prebuilt make
- **WHEN** an install names a package for building, and the consumer registers no toolchain for native builds
- **THEN** node-gyp gets the GNU make pinned for its execution platform, and the install reaches no target that builds or configures one

#### Scenario: A consumer's make
- **WHEN** the consumer registers a `yarn_native_build_toolchain` with a make of its own for the execution platform
- **THEN** node-gyp gets that make and not the pinned one

#### Scenario: Linux executor of musl
- **WHEN** the only Linux execution platform of the target's CPU says it is of musl, and a dependency that does not reach a named package is built, and one that does
- **THEN** the first builds, and the second fails, naming the package and the target platform and saying to register a toolchain with a make that runs there; with one registered, node-gyp runs on that platform with its make

#### Scenario: The pinned make does not run
- **WHEN** the pinned make does not run where the package is built, as on a platform of musl that does not say so
- **THEN** the build of the package fails, naming that make, musl as the likely cause and the constraint for it

#### Scenario: A consumer's make does not run
- **WHEN** the make of a toolchain the consumer registers does not run where the package is built
- **THEN** the build of the package fails, naming that make and saying that it is the registered toolchain's, and does not name musl as the cause

#### Scenario: Node.js that does not start
- **WHEN** the Node.js toolchain's program does not start where the package is built, as on a platform of musl that does not say so
- **THEN** the build of the package fails, naming musl as the likely cause and the constraint for it

#### Scenario: No C/C++ toolchain for the target
- **WHEN** no registered C/C++ toolchain builds for the target platform, and a dependency that does not reach a named package is built, and one that does
- **THEN** the first builds, and the second fails, naming the package and the target platform and saying what is missing
