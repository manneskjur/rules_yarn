## ADDED Requirements

### Requirement: Production closures run no install script

Fetching an install with production closures SHALL run no `preinstall`, `install` or `postinstall` script, whether a package's or a workspace's own, and whatever the root manifest's `dependenciesMeta` asks for.

#### Scenario: The focused workspace's own script
- **WHEN** a workspace named for production has a `postinstall` that writes into `node_modules`
- **THEN** its closure is fetched, without what the script writes

#### Scenario: The root's own script
- **WHEN** the root is named for production and has a `postinstall` that needs a file of the project
- **THEN** its closure is fetched

#### Scenario: A package the project asks to build
- **WHEN** the root's `dependenciesMeta` has `built: true` for a package with a `postinstall`
- **THEN** the closure is fetched, with the package as published
