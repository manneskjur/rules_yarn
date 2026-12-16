## ADDED Requirements

### Requirement: Discovered workspaces

Installation SHALL install the dependencies of every workspace the selected Yarn discovers from the project's root `package.json`, whatever glob its `workspaces` field, or a workspace's own, uses, without the consumer listing them, and SHALL fail on a workspace outside the project or one it cannot watch. When the consumer gives the install the project's sources, the installed tree SHALL hold those files at their project paths, and each link Yarn writes from the root or a workspace to another workspace or to a `link:` directory SHALL resolve to that directory's files there, at run time as well as in actions.

#### Scenario: Workspace dependencies
- **WHEN** a project with two workspaces, each with its own dependency, is installed
- **THEN** each workspace's dependency is installed

#### Scenario: Workspaces Yarn discovers
- **WHEN** the root's `workspaces` names globs over two directory trees, one of them two levels deep, and a workspace has `workspaces` of its own
- **THEN** every workspace Yarn takes has its target, and a `package.json` no glob reaches has none

#### Scenario: Workspace the lockfile records that the project lacks
- **WHEN** the lockfile holds a workspace whose directory the project does not have
- **THEN** fetching fails and names the workspace

#### Scenario: Workspace through a symbolic link
- **WHEN** Yarn reaches a workspace only through a symbolic link inside the project
- **THEN** fetching fails and names the workspace

#### Scenario: Pattern outside the project
- **WHEN** a `workspaces` pattern reaches outside the project
- **THEN** fetching fails and names the pattern

#### Scenario: Dependency on another workspace
- **WHEN** a workspace depends on another workspace through `workspace:`, the install is given the project's sources, and a test takes the first workspace's target as runfiles and requires the second from a file of the first
- **THEN** the test succeeds, and the module it loads is the other workspace's copied file

## MODIFIED Requirements

### Requirement: Refetch on change

The installation SHALL be repeated when an input of the install declaration changes — a listed file, an attribute, the selected Yarn or Node.js, a workspace's `package.json`, or a directory where a `workspaces` pattern could find a workspace — and SHALL NOT be repeated otherwise while Bazel's caches are intact.

#### Scenario: Lockfile changed
- **WHEN** the lockfile and pin file change between two builds
- **THEN** the second build installs again and sees the new versions

#### Scenario: Nothing changed
- **WHEN** a second build runs with no input changed
- **THEN** nothing is fetched or installed again

#### Scenario: Yarn distribution overridden
- **WHEN** the Yarn distribution's repository is overridden with another bundle and nothing else changes
- **THEN** the install runs again with the new bundle

#### Scenario: Workspace added
- **WHEN** after a fetch the project's lockfile names a new workspace and its directory is then created where a pattern finds it
- **THEN** the next build installs again and gives the workspace its target

#### Scenario: Workspace removed
- **WHEN** a workspace's directory is removed
- **THEN** the next build installs again and the workspace's target is gone

#### Scenario: Workspace manifest edited
- **WHEN** a workspace's `package.json` is edited
- **THEN** the next build installs again and takes the edit

#### Scenario: Edit to a workspace's own files
- **WHEN** a file inside a workspace, or at the project root outside every pattern's directories, is added
- **THEN** nothing is installed again

## REMOVED Requirements

### Requirement: Workspaces

**Reason**: the consumer no longer lists the workspaces' `package.json` files; the selected Yarn discovers them.

**Migration**: remove `workspaces` from every `yarn.install`. "Discovered workspaces" states what replaces it.
