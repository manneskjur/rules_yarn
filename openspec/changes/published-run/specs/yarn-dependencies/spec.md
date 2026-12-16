## ADDED Requirements

### Requirement: Yarn decides a named package's build

For each installed version of a package the install declaration names for building, the build Yarn would run SHALL be taken from the selected Yarn, as its pnpm linker decides it, through the API Yarn publishes: the lifecycle scripts Yarn runs as its manifest reader reads them, Yarn's own `node-gyp rebuild` for a package with a `binding.gyp` and no `install` script, or why Yarn would skip the build. The project's `dependenciesMeta` SHALL be applied, with a name in `build` standing for `built: true`, and which architectures a package is built for SHALL be the install's, not the host's. A build Yarn would skip SHALL be refused with Yarn's reason; then what Yarn would run SHALL be held to what the build runs, the package's node-gyp with `rebuild --release`, a package without a `binding.gyp` refused, each refusal naming the package.

#### Scenario: The project disables the build
- **WHEN** the project's `dependenciesMeta` sets `built: false` for a package the install names for building
- **THEN** fetching fails, naming the package, with Yarn's reason

#### Scenario: Yarn's decision, whatever the host
- **WHEN** packages are installed for an architecture other than the host's: one with an `install` script and a `binding.gyp`, one with only a `binding.gyp`, one whose `install` script is not a string, one with a `postinstall` script, one for that architecture alone, and one whose build the project disables
- **THEN** each is reported with the scripts Yarn would run, Yarn's own `node-gyp rebuild` for the second and third, the package for that architecture alone as for any other, and the last as skipped, in Yarn's words
