## ADDED Requirements

### Requirement: Workspace targets

The root and each workspace SHALL be a target of the install repository, `:workspace` for the root and `:<workspace>/workspace` for a workspace. Each SHALL hold the workspace's copied files, its links and `.bin` entries, everything those links reach, for each workspace it links, or that holds a `link:` directory it links, that workspace's target's contents, and the contents of the root's target and of every workspace's target whose directory encloses its own. Each SHALL be excluded from the install repository's wildcard patterns. Each SHALL carry `YarnNodeModulesInfo` whose root is the workspace's own `node_modules`. Building one SHALL build nothing it does not reach, whatever cycles the workspaces' dependencies form. Without the project's sources, building one SHALL fail and name the attribute that gives them.

#### Scenario: Only the workspace's closure
- **WHEN** a test takes one workspace's target as runfiles
- **THEN** its runfiles hold that workspace's files, the root's, the workspaces it links and the installed packages those reach, and no other workspace's files or installed package

#### Scenario: Only what the workspace reaches is built
- **WHEN** a build with no outputs yet builds one workspace's target
- **THEN** no installed package and no workspace's files that target does not hold are built or copied

#### Scenario: Root files
- **WHEN** a workspace's file requires a package that only the root depends on, or reads a file of the root
- **THEN** both are found from the workspace's target

#### Scenario: Nested workspace
- **WHEN** a workspace's directory is inside another workspace's, and a file of the inner one requires a package only the outer one depends on
- **THEN** it is found from the inner workspace's target

#### Scenario: Link into another workspace's directory
- **WHEN** a workspace links a directory inside another workspace, and a file of that directory requires a package that other workspace depends on
- **THEN** it is found from the linking workspace's target

#### Scenario: Workspace cycle
- **WHEN** two workspaces depend on each other and the install is given the project's sources
- **THEN** each workspace's target holds both workspaces, and requiring either from the other succeeds

#### Scenario: Edit to one workspace
- **WHEN** a file of one workspace changes between two builds of another workspace's target that does not reach it
- **THEN** the second build copies nothing

#### Scenario: No sources
- **WHEN** the install is not given the project's sources and a workspace's target is built
- **THEN** the build fails and names `sources`, and building the install repository's wildcard pattern succeeds as before

## MODIFIED Requirements

### Requirement: Supported lockfiles and protocols

Installation SHALL accept a lockfile written by Yarn 2 or later whose cache key matches the selected distribution's, with entries resolved through `npm:`, `patch:`, `workspace:` or `link:` to a directory inside the project, and SHALL refuse anything else before installing, naming what it refuses.

#### Scenario: Unsupported protocol
- **WHEN** the lockfile holds an entry resolved through `git:`, `exec:`, `file:`, `portal:`, a tarball URL, or an `npm:` entry carrying its own archive URL
- **THEN** fetching fails and names the entry and its protocol

#### Scenario: Yarn 1 lockfile
- **WHEN** the lockfile was written by Yarn 1
- **THEN** fetching fails and says the lockfile is a Yarn 1 lockfile

#### Scenario: Different Yarn
- **WHEN** the project's `packageManager` names a Yarn version other than the selected distribution's, or the lockfile's cache key differs from the selected distribution's
- **THEN** fetching fails and names both

#### Scenario: Patch file
- **WHEN** a `patch:` entry refers to a patch file in the project and the consumer lists that file in the install declaration
- **THEN** installation succeeds, and without the file listed it fails naming the file

#### Scenario: Link inside the project
- **WHEN** a workspace depends on a directory inside the project through `link:`
- **THEN** installation succeeds

#### Scenario: Link outside the project
- **WHEN** the lockfile holds a `link:` entry whose path, from the workspace that declares it, leaves the project
- **THEN** fetching fails and names the entry

#### Scenario: Link to its own workspace or an ancestor
- **WHEN** the lockfile holds a `link:` entry whose path, from the workspace that declares it, is that workspace's directory or one of its ancestors
- **THEN** fetching fails and names the entry

#### Scenario: Link declared outside a workspace
- **WHEN** the lockfile holds a `link:` entry whose `locator` is missing or is not a workspace
- **THEN** fetching fails and names the entry

### Requirement: Faithful layout as artifacts

Each installed package SHALL be a Bazel artifact and each link between packages a symlink artifact, so that the layout Yarn computed is preserved exactly — links into the project's own directories excepted, which are created only when the install is given the project's sources — and using it SHALL need no network access. A package whose pinned tarball, extracted and normalised as the build does, gives the tree Yarn laid out, and holds no two entries differing only by case or Unicode normalisation, SHALL be built from that tarball, without a second uncompressed copy kept by the install; every other package SHALL keep its archive; and the tree built SHALL be the one Yarn laid out, or the build SHALL fail.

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
- **WHEN** an installed package's tarball contains a symbolic link
- **THEN** fetching fails and names the package and the link

#### Scenario: Package built from its tarball
- **WHEN** a package's pinned tarball, extracted and normalised as the build does, gives the tree Yarn laid out, and holds no two entries differing only by case or Unicode normalisation
- **THEN** the install repository holds no copy of its files, and the built package's files are the ones Yarn laid out

#### Scenario: Tarball that does not give Yarn's tree
- **WHEN** Yarn lays out a package whose pinned tarball, extracted and normalised as the build does, gives a tree other than Yarn's, or holds two entries differing only by case or Unicode normalisation
- **THEN** the package is built from its archive, and the built package's files are the ones Yarn laid out

#### Scenario: Extraction at build time that differs from Yarn's layout
- **WHEN** a package was chosen to be built from its tarball, and the files the build action extracts — on an execution platform other than the host that chose, say — differ from the files Yarn laid out for it
- **THEN** the build fails and names the package

### Requirement: Workspaces

Installation SHALL install the dependencies of every workspace the project declares, provided the consumer lists their `package.json` files, and SHALL fail on a workspace it was not given. When the consumer gives the install the project's sources, the installed tree SHALL hold those files at their project paths, and each link Yarn writes from the root or a workspace to another workspace or to a `link:` directory SHALL resolve to that directory's files there, at run time as well as in actions.

#### Scenario: Workspace dependencies
- **WHEN** a project with two workspaces, each with its own dependency, is installed with both `package.json` files listed
- **THEN** each workspace's dependency is installed

#### Scenario: Workspace not listed
- **WHEN** the lockfile holds a workspace whose `package.json` the consumer does not list
- **THEN** fetching fails and names the workspace

#### Scenario: Dependency on another workspace
- **WHEN** a workspace depends on another workspace through `workspace:`, the install is given the project's sources, and a test takes the first workspace's target as runfiles and requires the second from a file of the first
- **THEN** the test succeeds, and the module it loads is the other workspace's copied file

#### Scenario: Linked directory
- **WHEN** a workspace depends on a directory inside the project through `link:` and the install is given the project's sources
- **THEN** requiring that dependency from a file of the workspace loads the directory's copied file

#### Scenario: Linked directory with no sources
- **WHEN** a link Yarn writes points at a project directory none of whose files are among the sources
- **THEN** building a target that holds the link fails and names the link and the directory

#### Scenario: Source outside the project
- **WHEN** a file among the sources is outside the project's directory, in another repository, or under a `node_modules` or `.yarn` directory
- **THEN** building a target that holds the sources fails and names the file

#### Scenario: Two sources on one path
- **WHEN** two files among the sources have the same path relative to the project
- **THEN** building a target that holds the sources fails and names both

#### Scenario: Sources not visible
- **WHEN** the sources target is not visible to the install repository
- **THEN** building a workspace's target fails with Bazel's visibility error naming the sources target

#### Scenario: The whole tree is unchanged
- **WHEN** the install is given the project's sources
- **THEN** `:node_modules` and the targets per direct dependency hold exactly what they hold without them
