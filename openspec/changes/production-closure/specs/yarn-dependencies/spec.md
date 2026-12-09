## ADDED Requirements

### Requirement: Production closures

For each workspace the install declaration names for production (`.` for the root), with the workspaces whose dependencies it excludes, the install repository SHALL have a target, `:<workspace>/production` (`:production` for the root), whose packages and links are exactly those that the install's Yarn installs for `yarn workspaces focus <workspace's name> --production` over the project, the lockfile and the architectures of the install, with the `node-modules` linker, lifecycle scripts disabled and each excluded workspace's `dependencies`, `devDependencies`, `peerDependencies` and `optionalDependencies` removed. The target SHALL carry `YarnProductionInfo`, giving for each location Yarn installs a package at its path under the project root, the package's name and version and the install's own artifact for that package, and for each link Yarn writes its path under the project root and its target exactly as Yarn wrote it. A package named in `build` SHALL be the built one. Building the target SHALL build no package it does not hold. A named or excluded directory that is not a workspace, a workspace without a name, and a workspace excluding itself SHALL be refused when fetching, naming it; and a location whose files differ from the install's artifact for that package, or whose package the install did not lay out, SHALL fail the fetch, naming the package.

#### Scenario: Yarn's selection
- **WHEN** a workspace's production target is compared with what a separate run of the same Yarn, `yarn workspaces focus <name> --production` with the `node-modules` linker on a copy of the project, writes to disk
- **THEN** the target's locations, with each one's name and version, are exactly the directories holding a `package.json` under that run's `node_modules` directories, each location's artifact holds the files that run wrote there (nested `node_modules` aside), and the target's links are exactly that run's symlinks with their targets

#### Scenario: No dev dependencies
- **WHEN** the focused workspace and a workspace it depends on each have a dev dependency that nothing in the closure depends on otherwise
- **THEN** neither dev dependency is in the target

#### Scenario: Optional peer provided only by a dev dependency
- **WHEN** a production dependency has an optional peer that the full install satisfies from a workspace's dev dependency
- **THEN** the peer and its dependencies are not in the target

#### Scenario: Workspace and link edges
- **WHEN** the focused workspace depends on one workspace through `workspace:` and on another through `link:`
- **THEN** the first's production dependencies are in the target and the second's are not, and both links are among the target's links

#### Scenario: Excluded workspace
- **WHEN** the focused workspace depends through `workspace:` on an excluded workspace, one of whose dependencies another workspace in the closure also depends on
- **THEN** the excluded workspace's links are written and its directory is among the excluded ones, its other dependencies are not in the target, and the shared one is

#### Scenario: Hoisting conflict
- **WHEN** two packages in the closure depend on different versions of one package
- **THEN** one version is at `node_modules/<name>` and the other nested under its dependent, as in Yarn's run

#### Scenario: No lifecycle scripts
- **WHEN** a package in the closure has a `postinstall` script that writes a file
- **THEN** the file is not in that package's artifact

#### Scenario: Built package
- **WHEN** on Linux, a package named in `build` is in the closure
- **THEN** its location's artifact is the built package, and requiring it from a copy of the production tree succeeds

#### Scenario: Relocated
- **WHEN** a test copies every package of the target to its path under a new directory and creates every link there
- **THEN** every link's target is relative, and every production dependency of every workspace in the closure is required from that workspace's directory there

#### Scenario: Named architectures
- **WHEN** the install names Linux and x86-64, on any host, and a production dependency has per-platform optional dependencies
- **THEN** the target holds the Linux x86-64 package

#### Scenario: Only the closure is built
- **WHEN** a build with no outputs yet builds a production target
- **THEN** the directories of the packages it holds are built, and no other package's directory is

#### Scenario: Not a workspace
- **WHEN** the install names for production, or excludes, a directory that is not one of its workspaces
- **THEN** fetching fails and names it
