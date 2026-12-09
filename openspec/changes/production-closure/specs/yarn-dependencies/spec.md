## ADDED Requirements

### Requirement: Production closures

For each workspace the install declaration names for production (`.` for the root), the install repository SHALL have a target, `:<workspace>/production` (`:production` for the root), whose package locations and links are exactly those that the install's Yarn writes for `yarn workspaces focus <workspace's name> --production`, with the `node-modules` linker and lifecycle scripts disabled, on a copy of the project, lockfile and architectures the install used, before any install ran in it. The target SHALL carry `YarnProductionInfo`, giving for each location Yarn installs a package at: its path under the project root, the label of the package's target, the package's name, version and locator, the install's own artifact for that package, and the files Yarn's tree has executable there; for each link Yarn writes: its path under the project root and its target exactly as Yarn wrote it; and the project directories those links point at that the target does not carry. Each package a production target holds SHALL have a target of the install repository, `:store/<its store directory's name>`, whose only file is that package's artifact. The install repository SHALL also have `production.bzl`, defining `PRODUCTION`, a dict from each production workspace's directory to a struct of the same packages, links and directories as that target's `YarnProductionInfo`, each package's label written as `Label("//:store/<name>")` with no repository name; its bytes SHALL NOT depend on the output base. A package named in `build` SHALL be the built one. Building the target SHALL build no package it does not hold. Fetching SHALL fail, naming the cause, when: a named directory is not a workspace, or the workspace has no name; the project sets a `node-modules` linker setting in `.yarnrc.yml` or `installConfig` in a manifest; a location's locator, without its virtual part, is not one the install laid out; a location's files differ from the install's for that locator other than by Yarn making a `.bin` entry's target executable; a link's target leaves the project root, or is neither a location nor a workspace or `link:` directory of the project; or Yarn's record of the layout has an unknown format or disagrees with its package map.

#### Scenario: Yarn's selection
- **WHEN** a workspace's production target is compared with what a separate run of the same Yarn, `yarn workspaces focus <name> --production` with the `node-modules` linker on a copy of the project, writes to disk
- **THEN** the target's locations, with each one's name and version, are exactly the directories holding a `package.json` under that run's `node_modules` directories; each location's artifact holds the bytes that run wrote there, leaving out only the locations nested in it and their `.bin`; each location's executables are exactly the files at mode 755 there; and the target's links are exactly that run's symlinks with their targets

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
- **WHEN** a package's tarball holds a directory named `node_modules` that is not one of Yarn's locations
- **THEN** its files are in that package's artifact and compared like any other

#### Scenario: No lifecycle scripts
- **WHEN** a package in the closure has a `postinstall` script that writes a file
- **THEN** the file is not in that package's artifact

#### Scenario: Built package
- **WHEN** on Linux, a package named in `build` is in the closure
- **THEN** its location's artifact is the built package, and requiring it from a copy of the production tree succeeds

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
