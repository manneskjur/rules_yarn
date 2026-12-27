## ADDED Requirements

### Requirement: Packages for no declared platform in an archive

For a package that Yarn left out of an install with `production_cache`, being for none of its `supported_architectures`, the install SHALL give archives the package's cache file when a workspace reaches it without passing a dependency that is surely optional. The file of a package of the registry SHALL be made from its pinned tarball. A workspace's optional dependency SHALL NOT count as surely optional when the workspace has the same package by that name without the optional entry, from its `dependencies`, its `devDependencies` or `packageExtensions`, unless its `dependenciesMeta` says that name is optional. The install SHALL NOT download the tarball of any other package so left out, but for the original of a patched one.

#### Scenario: Hidden, for no declared platform

- GIVEN a workspace whose production dependency on a package for none of the install's `supported_architectures` a development dependency of the same name hides, and another workspace that has the package as an optional dependency
- WHEN production archives of the first are built for Linux and for macOS
- THEN each is built, and holds nothing of the package

#### Scenario: An override that leaves out the optional entry of such a package

- GIVEN a workspace that has such a package as an optional and as a development dependency
- WHEN an archive of it with development dependencies, whose `manifests` leave the optional entry out, is built
- THEN the archive is built

#### Scenario: Optional alone

- GIVEN a package for none of the install's `supported_architectures` that every dependent has as an optional dependency alone
- WHEN an archive is analysed
- THEN no action makes a cache file of the package, and its tarball is not downloaded

#### Scenario: Patched

- GIVEN such a hidden package that a `patch:` entry changes
- WHEN a production archive of the workspace that hides it is built
- THEN the archive is built

#### Scenario: Patched with a patch that does not apply

- GIVEN such a hidden package whose `patch:` entry does not apply to it
- WHEN the project is installed
- THEN the install succeeds, and only an archive that needs the package fails, naming it and giving Yarn's reason

#### Scenario: Another error while the file is made

- GIVEN such a hidden patched package
- WHEN Yarn fails to make its file for any reason but that the patch does not apply
- THEN the install fails with that error

#### Scenario: Required by a package that Yarn first visits as optional

- GIVEN a package that requires one for no declared platform, and that is an optional dependency of one workspace and a required one of another
- WHEN the project is installed
- THEN the install's graph names the cache file of the package for no declared platform
