## MODIFIED Requirements

### Requirement: Lockfile checksums

A package whose lockfile entry records a checksum SHALL match it, including a patched package, before any file of it can be used. A package the install downloads SHALL be checked as the install is fetched; any other SHALL be checked no later than the action that unpacks it, or that puts it in an archive, whether or not Yarn would check it there. A checksum SHALL be checked against the package as made at the compression level its own cache key names, and one whose cache key is not the install's, or that has none, SHALL be refused. A package whose entry records none SHALL be unpacked by the pinned Yarn's own code. No file of a package SHALL come from any bytes but those checked.

#### Scenario: Lockfile of several cache keys
- **WHEN** a lockfile records a checksum of another cache key than the install's, or of none
- **THEN** fetching fails and names the package

#### Scenario: Tarball that is no package
- **WHEN** the pinned tarball of a package without a checksum holds no package
- **THEN** the build of a target that uses it fails and names it

#### Scenario: Checksum mismatch
- **WHEN** the lockfile records a checksum that does not match the package Yarn produces from the verified tarball, and a target that uses the package is built
- **THEN** the build fails and names the package, the lockfile's checksum and the one found

#### Scenario: Mismatch of a package not used
- **WHEN** the lockfile records such a checksum for a package the install does not download, and a target that does not use it is built
- **THEN** the target builds

#### Scenario: Mismatch of a patched package
- **WHEN** the lockfile records a checksum that does not match a package Yarn patches, the source of one, or a package named in `build`
- **THEN** fetching fails and names the package

#### Scenario: Mismatch in an archive
- **WHEN** an archive needs a package whose lockfile checksum does not match, even one that only some platforms use and that is optional in the archived workspace
- **THEN** building the archive fails and names the package

#### Scenario: Built-in patch
- **WHEN** a project depends on a package the pinned Yarn patches by default, such as `typescript`
- **THEN** installation succeeds and the installed package is the patched one the lockfile records

### Requirement: Faithful layout as artifacts

Each installed package SHALL be a Bazel artifact and each link between packages a symlink artifact, so that the layout Yarn computed is preserved exactly — links from one workspace to another excepted, which are recorded for the next change to create — and using it SHALL need no network access. The tree built for a package SHALL be the one Yarn unpacks for it, or the build SHALL fail. A package whose files Yarn takes from its tarball alone SHALL be built from that tarball, without a second copy kept by the install; every other package SHALL keep an archive of Yarn's own tree.

#### Scenario: Offline use
- **WHEN** a test takes the installed tree as runfiles, requires a dependency, and runs with network access blocked
- **THEN** the test succeeds

#### Scenario: File names Bazel labels cannot hold
- **WHEN** an installed package contains a file whose name contains `:`
- **THEN** the file is present in the installed tree

#### Scenario: Executables
- **WHEN** an installed package declares a `bin`
- **THEN** the installed tree's `.bin` entry for it runs that package's executable

#### Scenario: Shared package
- **WHEN** two installed packages depend on the same package instance
- **THEN** both resolve it to the same real path

#### Scenario: Link inside a package
- **WHEN** an installed package's tarball contains a symbolic link, and a target that uses the package is built
- **THEN** the build fails and names the package and the link

#### Scenario: Package built from its tarball
- **WHEN** Yarn neither patches a package nor leaves it out for its platform
- **THEN** the install repository holds no copy of its files, and the built package's files are the ones Yarn unpacks

#### Scenario: Tarball that does not give Yarn's tree
- **WHEN** Yarn patches a package, or lays one out empty because it is for another platform
- **THEN** the package is built from its archive, and the built package's files are the ones Yarn laid out

#### Scenario: Extraction at build time that differs from Yarn's layout
- **WHEN** a package's action unpacks its tarball to another checksum than the install gave for it
- **THEN** the build fails and names the package

#### Scenario: Names that collide
- **WHEN** a package's tarball holds two names that differ only by case or Unicode normalisation, and a target that uses the package is built, on any platform
- **THEN** the build fails and names the package and both names

## ADDED Requirements

### Requirement: Packages an install downloads

Fetching an install SHALL download only the sources of patched packages, the packages named in `build` and any `npm:` package whose entry has neither a checksum nor `conditions`, and SHALL give the layout it would give with every package's files, unless the install sets `production`, `hoisted`, or Yarn loads a plugin that is neither its own nor the ruleset's. It then SHALL download every package, and the log SHALL say why.

#### Scenario: Ordinary install
- **WHEN** the install's repository alone is fetched, for a project with patched, built and other packages
- **THEN** only the patched packages' sources and the built packages are downloaded, and the layout is the one every package's files give

#### Scenario: Install that needs every package
- **WHEN** an install does one of those
- **THEN** every package is downloaded, the layout is the same, and the log says why
