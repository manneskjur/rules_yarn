## ADDED Requirements

### Requirement: Hoisted tree

When the install declaration sets `hoisted`, the install repository SHALL have a target, `:hoisted`, whose one directory artifact holds exactly the package files and links that the install's Yarn writes for `yarn install --immutable --mode=skip-build` with the `node-modules` linker, lifecycle scripts disabled and umask 022, on a copy of the project, lockfile and architectures the install used, dev dependencies included, except the links that lead into a workspace or a `link:` directory and Yarn's own records (`node_modules/.yarn-state.yml`, `node_modules/.package-map.json`). The directory SHALL stand for the project root. Each package location SHALL hold the install's own files of its package, compared byte for byte with Yarn's tree, the built ones for a package named in `build`; each link Yarn wrote that leads to a package location SHALL be a symlink with Yarn's relative target; every file and directory SHALL be mode 0755, whatever Yarn's modes, so that the tree's digest is the same wherever it is assembled. The target SHALL carry `YarnHoistedInfo`, giving the directory as one `File`, the links it leaves out with their targets and the directories they lead into, the locations of built packages, the files Yarn's tree has executable (as data, Yarn's tree only), a listing of the directory written from a walk of it on disk, and the architectures, Yarn version and Node.js version. Without `hoisted`, the install SHALL be as it is without this requirement: no other Yarn run, no `:hoisted` target and no store target that a production entry does not need.

#### Scenario: Yarn's tree
- **WHEN** the hoisted target is compared with what a separate run of the same Yarn, `yarn install` with the `node-modules` linker on a copy of the project, writes to disk
- **THEN** the files and links under the directory's `node_modules` directories, with the links given as data added, are exactly those under that run's, files by bytes and links by target, and the executables are exactly the files with the owner execute bit there

#### Scenario: One input
- **WHEN** a rule reads the hoisted target's providers
- **THEN** `YarnHoistedInfo.tree` is one directory `File` and `DefaultInfo.files` holds it alone

#### Scenario: Dev dependencies
- **WHEN** the root and two workspaces each have a dev dependency
- **THEN** all three are in the tree

#### Scenario: Links into workspaces
- **WHEN** the root's `node_modules` links to each workspace and a workspace depends on another through `link:`
- **THEN** those links are not in the tree, and are given with Yarn's targets as data, with the workspaces' directories

#### Scenario: Hoisting conflict
- **WHEN** two packages depend on different versions of one package
- **THEN** one version is at `node_modules/<name>` and the other nested under its dependent, as in Yarn's run

#### Scenario: One location for two peer sets
- **WHEN** a package with an optional peer is depended on by a workspace that provides the peer and by one that does not
- **THEN** the install has two instances of it, and the tree one location

#### Scenario: Staged beside the workspaces
- **WHEN** a test copies the tree out, creates the links given as data and copies in the directories named
- **THEN** a workspace requires its dependencies, its dev dependency and packages it does not declare that are hoisted, and a dev dependency's `.bin` entry runs

#### Scenario: Listing
- **WHEN** the hoisted target's listing is compared with a walk of its directory on disk
- **THEN** it lists every directory, every file by bytes with its execute bit as found, and every link by target, in byte order of path, and every file has the execute bit

#### Scenario: One mode
- **WHEN** the assembler is given package files at 0644, 0600 and 0555
- **THEN** every file and directory of the tree is 0755

#### Scenario: Two clean fetches
- **WHEN** the hoisted target is built in a second output base with the repository contents cache off
- **THEN** its listing is byte-identical to the first's

#### Scenario: Built package
- **WHEN** a package named in `build` has one instance in the install, and the target platform is Linux
- **THEN** its location in the tree holds the install's build of it, and it is among the built locations

#### Scenario: Built package, not Linux
- **WHEN** a package named in `build` has one instance in the install, and the target platform is not Linux
- **THEN** building the hoisted target fails with the install's message that building is supported only on Linux

#### Scenario: Built package with several instances
- **WHEN** a package named in `build` has more than one instance in the install, on any host
- **THEN** fetching fails naming its location and the install's instances

#### Scenario: Package shipping files in its root node_modules
- **WHEN** a package's tarball holds files in its own root `node_modules` directory, which Yarn's `node-modules` linker empties
- **THEN** fetching fails, naming the package and the files, and saying the linker empties that directory

#### Scenario: Architectures not named for one platform
- **WHEN** `hoisted` is set and `supported_architectures` is empty, lacks one of `os`, `cpu` and `libc`, or names any of them with more than one value, no value, or `current`
- **THEN** fetching fails before any Yarn run, naming the attribute and the key

#### Scenario: Linker settings
- **WHEN** `hoisted` is set and `.yarnrc.yml` sets `nmHoistingLimits`, `nmSelfReferences` or `nmMode`, or a staged manifest sets `installConfig`
- **THEN** fetching fails before any Yarn run, naming the setting and the file

#### Scenario: Workspace with a bin
- **WHEN** `hoisted` is set and a workspace's manifest declares `bin`
- **THEN** fetching fails before any Yarn run, naming the manifest

#### Scenario: Stray file
- **WHEN** Yarn's tree holds a file in a `node_modules`, scope or `.bin` directory other than `node_modules/.yarn-state.yml` and `node_modules/.package-map.json`
- **THEN** fetching fails naming the file, for `hoisted` and for `production` alike

#### Scenario: Registry request
- **WHEN** the hoisted Yarn run asks the loopback registry for anything the install did not fetch
- **THEN** fetching fails naming each request

#### Scenario: Without hoisted
- **WHEN** `hoisted` is not set
- **THEN** the repository has no `:hoisted` target and no store target, and no hoisted layout file
