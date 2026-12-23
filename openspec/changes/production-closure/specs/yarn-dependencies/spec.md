## ADDED Requirements

### Requirement: Production closures

For each workspace the install declaration names for production (`.` for the root), the install repository SHALL have a target, `:<workspace>/production` (`:production` for the root), whose package locations and links are exactly those that the install's Yarn writes for `yarn workspaces focus <workspace's name> --production`, with the `node-modules` linker, lifecycle scripts disabled and umask 022, on a copy of the project, lockfile and architectures the install used, before any install ran in it. The target SHALL carry `YarnProductionInfo`, giving for each location Yarn installs a package at: its path under the project root, the label of the package's target, the package's name, version and locator, the install's own artifact for that package, and the files whose owner execute bit Yarn's tree has set there; for each link Yarn writes: its path under the project root and its target exactly as Yarn wrote it, for the links in each `node_modules` directory Yarn wrote (its scope and `.bin` directories included), and not for a link among a package's own files; and the project directories those links point at that the target does not carry. Each locator a production target holds, without its virtual part, SHALL have a target of the install repository, `:store/<name>@<version>-<first 12 hex digits of the SHA-256 of that locator>`, whose only file is the artifact of one of the install's store directories for it, chosen the same way on every fetch. The install repository SHALL also have `production.bzl`, defining `PRODUCTION`, a dict from each production workspace's directory to a struct of the same packages, links and directories as that target's `YarnProductionInfo`, each package's label written as `Label("//:store/…")` with no repository name; its bytes SHALL NOT depend on the output base or the host's umask; it SHALL be written whatever happens, holding `PRODUCTION = {}` when the install names no production workspace, and failing when loaded, with the install's message, when the install failed. Building the target SHALL build no package it does not hold. Fetching SHALL fail, naming the cause, when: a named directory is not a workspace, the workspace has no name, or a directory is named twice; `production` is given and `supported_architectures` is not, or does not name each of `os`, `cpu` and `libc`; a package named in `build` is in the closure; the project sets `nmHoistingLimits`, `nmSelfReferences` or `nmMode` in `.yarnrc.yml` or `installConfig` in a manifest; a workspace in the closure declares `bin`; the focus made any request the loopback registry refused, whatever Yarn's exit status; a store target's name is not a valid target name; a location's `package.json` cannot be read; a location's locator, without its virtual part, is not one the install laid out; a location's files differ from the install's for that locator other than by Yarn making a `.bin` entry's target executable; a link's target leaves the project root, or is neither a location nor a workspace or `link:` directory of the project; or Yarn's record of the layout has an unknown format or disagrees with its package map.

#### Scenario: Yarn's selection
- **WHEN** a workspace's production target is compared with what a separate run of the same Yarn, `yarn workspaces focus <name> --production` with the `node-modules` linker on a copy of the project, writes to disk
- **THEN** the target's locations, with each one's name and version, are exactly the directories holding a `package.json` under that run's `node_modules` directories; each location's artifact holds the bytes that run wrote there, leaving out only the locations nested in it and their `.bin`; each location's executables are exactly the files with the owner execute bit there, the separate run and the fetch both under a umask of 027; and the target's links are exactly that run's symlinks with their targets

#### Scenario: No dev dependencies
- **WHEN** the focused workspace and a workspace it depends on each have a dev dependency that nothing in the closure depends on otherwise
- **THEN** neither dev dependency is in the target

#### Scenario: Optional peer provided only by a dev dependency
- **WHEN** a production dependency has an optional peer that the full install satisfies from a workspace's dev dependency
- **THEN** the peer and its dependencies are not in the target

#### Scenario: Workspace and link edges
- **WHEN** the focused workspace depends on one workspace through `workspace:` and on a directory through `link:`
- **THEN** the workspace's production dependencies are in the target and nothing in the `link:` directory's manifest is, both links are among the target's links, and both directories are among the directories the target does not carry

#### Scenario: Hoisting conflict
- **WHEN** two packages in the closure depend on different versions of one package
- **THEN** one version is at `node_modules/<name>` and the other nested under its dependent, as in Yarn's run

#### Scenario: Executable bin target
- **WHEN** a package in the closure declares a `bin` whose file its tarball has at mode 644
- **THEN** that file is among the location's executables, and a `.bin` link to it is among the target's links

#### Scenario: Package shipping its own node_modules
- **WHEN** a package's tarball holds a directory named `node_modules` below the package's root that is not one of Yarn's locations
- **THEN** its files are in that package's artifact and compared like any other

#### Scenario: Package shipping files in its root node_modules
- **WHEN** a package's tarball holds files in its own root `node_modules` directory, which Yarn's `node-modules` linker empties
- **THEN** fetching fails, naming the package and the files, and saying the linker empties that directory

#### Scenario: No lifecycle scripts
- **WHEN** a package in the closure has a `postinstall` script that writes a file
- **THEN** the file is not in that package's artifact, and a focus that ran the script would fail the location's comparison with the install

#### Scenario: Built package
- **WHEN** a package named in `build` is in the closure, on any host
- **THEN** fetching fails naming its location and `build`

#### Scenario: Link a package ships
- **WHEN** a package in the closure has a link among its own files
- **THEN** the link is among that package's files, compared with the install's, and not among the target's links

#### Scenario: Relocated
- **WHEN** a test copies every package of the target to its path under a new directory, applies the executables' modes, creates every link there and copies in the directories the target names
- **THEN** every link's target is relative and inside the new directory, and every production dependency of every workspace in the closure is required from that workspace's directory there

#### Scenario: Named architectures
- **WHEN** the install names Linux and x86-64, on any host, and a production dependency has per-platform optional dependencies
- **THEN** the target holds the Linux x86-64 package

#### Scenario: Another platform's package
- **WHEN** the install names only the host's architecture, and a production dependency has an optional dependency for another platform only
- **THEN** that package is not in the target

#### Scenario: Only the closure is built
- **WHEN** a build with no outputs yet builds a production target
- **THEN** the directories of the packages it holds are built, and no other package's directory is

#### Scenario: Dependency range overridden by a dev dependency
- **WHEN** the workspace named for production depends on `right@^1.0.0` and has a dev dependency `right@2.0.0`, and the lockfile, from Yarn, holds only `right@npm:2.0.0`
- **THEN** the install succeeds, and fetching fails naming the metadata request for `right` the loopback registry refused during the focus and the dev dependency's override as its likely cause

#### Scenario: Unlocked dependency
- **WHEN** a workspace named for production has a dependency its lockfile entry lacks
- **THEN** fetching fails with Yarn's lockfile error, and no production target is created

#### Scenario: Locator the install did not lay out
- **WHEN** the production run's record holds a locator, devirtualized, that no package of the install has
- **THEN** fetching fails and names the locator

#### Scenario: Link out of the project
- **WHEN** a link the production run wrote resolves outside the project root
- **THEN** fetching fails and names the link

#### Scenario: Linker settings
- **WHEN** the project's `.yarnrc.yml` sets `nmHoistingLimits`, `nmSelfReferences` or `nmMode`, or a manifest sets `installConfig`, and `production` is given
- **THEN** fetching fails and names the setting and its file

#### Scenario: Patched and unpatched
- **WHEN** the closure holds a patched package and the same version unpatched
- **THEN** they have different labels, and each location's artifact holds its own files, as the separate run wrote them

#### Scenario: One package at several locations
- **WHEN** one locator with a `bin` is at several locations, with different peer resolutions
- **THEN** all its locations share one label, and each location's executables are the ones the separate run has at that location

#### Scenario: Stable labels
- **WHEN** a dev dependency is added that changes the install's virtual instances of a package in the closure
- **THEN** that package's label is unchanged

#### Scenario: Architectures not named
- **WHEN** `production` is given and `supported_architectures` is not
- **THEN** fetching fails and names both attributes

#### Scenario: Architectures partly named
- **WHEN** `production` is given and `supported_architectures` names `os` and `cpu` but not `libc`
- **THEN** fetching fails naming `libc`, which Yarn would take as the host's

#### Scenario: Entry given twice
- **WHEN** `production` names one workspace twice
- **THEN** fetching fails naming it, and the install's error targets load

#### Scenario: Location without a readable manifest
- **WHEN** a location of Yarn's production tree has no readable `package.json`
- **THEN** fetching fails naming the file

#### Scenario: Workspace with a bin
- **WHEN** a workspace in the closure declares `bin`
- **THEN** fetching fails and names the workspace

#### Scenario: Generated file when the install fails
- **WHEN** a consumer loads `production.bzl` from an install that failed
- **THEN** loading fails with the install's message, not a missing file, and building a production target fails with the same message

#### Scenario: No production entries
- **WHEN** an install names no production workspace
- **THEN** its `production.bzl` defines `PRODUCTION = {}`, and no store target exists

#### Scenario: Loading-time view equals the provider
- **WHEN** a test rule is given a production target and, through a macro, the entry `production.bzl` has for it
- **THEN** both give the same paths, labels, names, versions, locators, executables, links and directories, and each label's target's file is the artifact the provider gives for that location

#### Scenario: Another apparent name
- **WHEN** the main module uses the install repository under another apparent name, loads its `production.bzl`, and gives a package's label to a rule's `string_keyed_label_dict`
- **THEN** the rule receives that package's directory artifact

#### Scenario: Deterministic generated file
- **WHEN** the same project is fetched in two output bases
- **THEN** the two `production.bzl` files are byte-identical

#### Scenario: Not a workspace
- **WHEN** the install names for production a directory that is not one of its workspaces
- **THEN** fetching fails and names it
