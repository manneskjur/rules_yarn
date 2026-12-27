## ADDED Requirements

### Requirement: What Yarn is given stays checked

An install SHALL have Yarn check each package it reads whose checksum Yarn checks, stand-ins in its cache included, against the `yarn.lock` it is given, and SHALL fail when one does not match, when any is missing, or when Yarn changed that file. A package that `conditions` make optional is one Yarn does not check; its own action does.

#### Scenario: Damaged stand-in
- **WHEN** a stand-in in Yarn's cache, of a package some dependent requires, is not the one whose checksum `yarn.lock` was given
- **THEN** the install fails with Yarn's own refusal, naming the package

#### Scenario: Missing stand-in
- **WHEN** a stand-in is not in Yarn's cache
- **THEN** the install fails, naming the tarball Yarn asked for

#### Scenario: Another package's tarball
- **WHEN** the tarball of a package the install downloads does not give the checksum `yarn.lock` records
- **THEN** the install fails with Yarn's own refusal, naming the package

#### Scenario: Changed lockfile
- **WHEN** the `yarn.lock` Yarn installed from is not, byte for byte, the one it was given
- **THEN** the install fails, saying what changed

#### Scenario: A checksum Yarn itself writes or drops
- **WHEN** an entry has no checksum and Yarn writes the one of the package it was given, or has one beside `conditions` and Yarn drops it
- **THEN** the install succeeds, and the package's action holds the package to the checksum
