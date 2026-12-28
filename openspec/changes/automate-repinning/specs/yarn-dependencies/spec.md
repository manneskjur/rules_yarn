## ADDED Requirements

### Requirement: The pin target asks only for what is not pinned
The pin target SHALL keep each well-formed pin of a resolution the lockfile's `npm:` entries still have, and SHALL ask the registry only for the other entries. It SHALL take no pin of one resolution for another, whatever their names and versions. Given `--all`, it SHALL ask for every entry. Unless a kept pin is wrong, the file it writes SHALL be, byte for byte, the one it writes with `--all`. It SHALL refuse any other argument, writing nothing.

#### Scenario: Nothing changed
- **WHEN** the pin target runs and the pin file covers the lockfile
- **THEN** it asks the registry for nothing, and the file stays as it was

#### Scenario: A package added
- **WHEN** the lockfile has one entry the pin file has not
- **THEN** the registry is asked for that package alone

#### Scenario: A package removed
- **WHEN** the pin file has a pin of no entry of the lockfile
- **THEN** the pin is dropped, and the registry is asked for nothing

#### Scenario: A malformed pin
- **WHEN** a pin has no SHA-512 integrity, or no http or https URL
- **THEN** that package alone is asked for again

#### Scenario: A wrong pin
- **WHEN** a pin's digest is well formed and not the package's
- **THEN** the pin target keeps it, the install refuses the package, and the pin target given `--all` mends it

#### Scenario: Another package of the same name and version
- **WHEN** the lockfile has a package by an alias, a patch, a URL or git
- **THEN** an alias has the pin of the package it names, and no pin is taken between any of the others and the registry's package of that name and version

#### Scenario: A merge
- **WHEN** the lockfile is a merge of two, and the pin file is either's
- **THEN** the registry is asked for the other's packages alone
