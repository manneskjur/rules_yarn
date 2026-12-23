## ADDED Requirements

### Requirement: Discovered workspaces

Installation SHALL install the dependencies of every workspace the selected Yarn discovers from the project's root `package.json`, whatever glob its `workspaces` field, or a workspace's own, uses, without the consumer listing them and without reading the project's configuration, and SHALL fail the fetch, keeping nothing, on workspaces Yarn cannot read, on a workspace outside the project, and wherever it could not watch where a workspace could appear. When the consumer gives the install the project's sources, the installed tree SHALL hold those files at their project paths, and each link Yarn writes from the root or a workspace to another workspace or to a `link:` directory SHALL resolve to that directory's files there, at run time as well as in actions.

#### Scenario: Workspace dependencies
- **WHEN** a project with two workspaces, each with its own dependency, is installed
- **THEN** each workspace's dependency is installed

#### Scenario: Workspaces Yarn discovers
- **WHEN** the root's `workspaces` names globs over two directory trees, one of them two levels deep, and a workspace has `workspaces` of its own
- **THEN** every workspace Yarn takes has its target, and a `package.json` no glob reaches has none

#### Scenario: Glob forms Yarn accepts
- **WHEN** the `workspaces` patterns use `**`, braces (one with a quoted alternative), `./` and `//`, a `node_modules` below a segment starting with `.`, and a workspace's own pattern is an extended glob starting with `!(`
- **THEN** every workspace Yarn takes has its target, and the extended glob is not taken for a negation

#### Scenario: Project configuration not read
- **WHEN** the project's directory holds a Yarn configuration, under the file name Yarn is reading, that names a plugin that does not exist
- **THEN** the workspaces are discovered as without it, and the project's directory is left unchanged

#### Scenario: Workspace the lockfile records that the project lacks
- **WHEN** the lockfile holds a workspace whose directory the project does not have
- **THEN** fetching fails and names the workspace

#### Scenario: Manifest Yarn cannot read
- **WHEN** a workspace's `package.json` cannot be read by Yarn, and is then fixed
- **THEN** fetching fails with Yarn's reason, naming no path of the host, and the next build succeeds without forcing a fetch

#### Scenario: Symbolic link to a directory where a pattern could pass through
- **WHEN** a directory a pattern lists holds a symbolic link to a directory or to a file outside the project, or a pattern's literal leading segment is a link to a directory
- **THEN** fetching fails and names the link, and once it is removed the next build succeeds

#### Scenario: Symbolic links that cannot be workspaces
- **WHEN** a directory a pattern lists holds a symbolic link to a file inside the project, at the pattern's last level or under `**`, or a dangling link
- **THEN** the install succeeds, and the link later re-pointed at a directory, or its target appearing as one, fails the next fetch, naming it

#### Scenario: Pattern outside the project
- **WHEN** a `workspaces` pattern, or one of its brace alternatives, is absolute, reaches outside the project or goes up after a glob
- **THEN** fetching fails and names the pattern, and the alternative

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

## MODIFIED Requirements

### Requirement: Refetch on change

The installation SHALL be repeated when an input of the install declaration changes — a listed file, an attribute, the selected Yarn or Node.js, a workspace's `package.json`, or a path where a `workspaces` pattern could find a workspace: a directory it could list or enter, a file in one, or a path it names that does not exist — and SHALL NOT be repeated otherwise while Bazel's caches are intact.

#### Scenario: Lockfile changed
- **WHEN** the lockfile and pin file change between two builds
- **THEN** the second build installs again and sees the new versions

#### Scenario: Nothing changed
- **WHEN** a second build runs with no input changed
- **THEN** nothing is fetched or installed again

#### Scenario: Yarn distribution overridden
- **WHEN** the Yarn distribution's repository is overridden with another bundle and nothing else changes
- **THEN** the install runs again with the new bundle

#### Scenario: Project moved
- **WHEN** a reproducible install's project is checked out at another path with the same content and built in a fresh output base sharing the repository cache
- **THEN** nothing is installed again

#### Scenario: Workspace added
- **WHEN** after a fetch the project's lockfile names a new workspace and its directory is then created where a pattern finds it — under a one-level glob, beside others two levels deep, under a workspace's own glob, under a glob or brace alternative whose directory did not exist, or three levels under `**`
- **THEN** the next build installs again and gives the workspace its target

#### Scenario: File becomes a workspace's directory
- **WHEN** after a fetch a file in a directory a pattern lists is replaced by a directory of the same name that holds a workspace, or by one that holds a directory holding one where the pattern enters it
- **THEN** the next build installs again and gives the workspace its target

#### Scenario: Workspace removed
- **WHEN** a workspace's directory is removed
- **THEN** the next build installs again and the workspace's target is gone

#### Scenario: Workspace manifest edited
- **WHEN** a workspace's `package.json` is edited
- **THEN** the next build installs again and takes the edit

#### Scenario: Edit to a workspace's own files
- **WHEN** a file inside a workspace that no `**` pattern reaches, or at the project root outside every pattern's directories, is added
- **THEN** nothing is installed again

#### Scenario: Writes Yarn's glob does not see
- **WHEN** files are written inside a directory whose name starts with `.`, or inside a `node_modules`, under a `**` pattern's tree
- **THEN** nothing is installed again

## REMOVED Requirements

### Requirement: Workspaces

**Reason**: the consumer no longer lists the workspaces' `package.json` files; the selected Yarn discovers them. "Discovered workspaces" carries every scenario of this requirement but "Workspace not listed", which "Workspace the lockfile records that the project lacks" replaces.

**Migration**: remove `workspaces` from every `yarn.install`. "Discovered workspaces" states what replaces it.
