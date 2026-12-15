## ADDED Requirements

### Requirement: Hoisted layout

When the install declaration sets `hoisted`, the install repository SHALL have a target, `:hoisted`, carrying `YarnHoistedInfo`, that gives as data over the install's own package artifacts exactly the package files and links that the install's Yarn writes for `yarn install --immutable --mode=skip-build` with the `node-modules` linker, lifecycle scripts disabled and umask 022, on a copy of the project, lockfile and architectures the install used, dev dependencies included, but Yarn's own records (`node_modules/.yarn-state.yml`, `node_modules/.package-map.json`). It SHALL map each location Yarn installs a package at, by path under the project root, to the install's directory artifact of that package, whose files SHALL be byte for byte Yarn's at that location; give each `.bin` entry that leads into a package location, and each link into a workspace or `link:` directory, with Yarn's relative target, and the directories those links lead into; give the package artifacts as one depset, which `DefaultInfo` holds too; give the files Yarn's tree has executable and those of them the install's package does not; give a listing naming each location's store target and a digest of its contents, the bins, links, directories and execute bits, which names nothing of the host; and give the architectures, Yarn version and Node.js version. No action SHALL copy a package for it. Without `hoisted`, the install SHALL be as it is without this requirement: no other Yarn run, no `:hoisted` target, no listing and no store target that a production entry does not need.

#### Scenario: Yarn's tree
- **WHEN** the layout is staged as a consumer stages it (each location a link to its artifact, a location others lie inside a directory of links to its artifact's entries, the bins and links created with their targets, the directories copied in) and compared with what a separate run of the same Yarn, `yarn install` with the `node-modules` linker on a copy of the project, writes to disk
- **THEN** the files and links under the `node_modules` directories are exactly those of that run, files by bytes through the staged links and links by target, and the executables are exactly the files with the owner execute bit there

#### Scenario: Data over the package artifacts
- **WHEN** a rule reads the hoisted target's providers
- **THEN** each location maps to a directory `File`, the files depset and `DefaultInfo.files` hold those artifacts, each once, and a package at several locations is one artifact

#### Scenario: Dev dependencies
- **WHEN** the root and two workspaces each have a dev dependency
- **THEN** all three are in the layout

#### Scenario: Links into workspaces
- **WHEN** the root's `node_modules` links to each workspace and a workspace depends on another through `link:`
- **THEN** those links are given with Yarn's targets, with the workspaces' directories, and are not package locations

#### Scenario: Hoisting conflict
- **WHEN** two packages depend on different versions of one package
- **THEN** one version is at `node_modules/<name>` and the other nested under its dependent, as in Yarn's run

#### Scenario: One location for two peer sets
- **WHEN** a package with an optional peer is depended on by a workspace that provides the peer and by one that does not
- **THEN** the install has two instances of it, and the layout one location

#### Scenario: Staged beside the workspaces
- **WHEN** the staged layout runs under `node --preserve-symlinks --preserve-symlinks-main`
- **THEN** a workspace requires its dependencies, its dev dependency and packages it does not declare that are hoisted, and every `.bin` entry, run by its target, gives what Yarn's own tree gives under plain Node.js

#### Scenario: Listing
- **WHEN** the hoisted target's listing is read
- **THEN** each location's digest equals one computed from its artifact and one computed from Yarn's own location, its bins and links are Yarn's links, and its executables are Yarn's

#### Scenario: Two clean fetches
- **WHEN** the hoisted target is built in a second output base with the repository contents cache off
- **THEN** its listing is byte-identical to the first's, and staged it is again Yarn's tree

#### Scenario: Built packages
- **WHEN** `hoisted` is set and `build` names any package
- **THEN** fetching fails before any Yarn run, naming the packages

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

#### Scenario: Link among packages that is not a bin
- **WHEN** Yarn's tree holds a link that leads into a package location and is not a `.bin` entry
- **THEN** fetching fails naming the link and the location

#### Scenario: Registry request
- **WHEN** the hoisted Yarn run asks the loopback registry for anything the install did not fetch
- **THEN** fetching fails naming each request

#### Scenario: Without hoisted
- **WHEN** `hoisted` is not set
- **THEN** the repository has no `:hoisted` target, no store target, no hoisted layout file and no listing
