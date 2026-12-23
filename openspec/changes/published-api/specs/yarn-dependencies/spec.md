## ADDED Requirements

### Requirement: Yarn reads the project

Installation SHALL take what it checks of the project — the lockfile, each resolution, patch, platform condition and the cache key —, which packages it fetches, and what it takes of the installed layout — each installed package's location and executables, the links between them and each workspace's scripts — from the selected Yarn itself, through the API Yarn gives its plugins, by a plugin of the ruleset's own that the install's configuration lists; it SHALL NOT read Yarn's install state or `node_modules/.package-map.json` for them. Where Yarn gives no answer, the ruleset's own rule SHALL decide. Fetching SHALL fail, naming why, when that plugin is missing, cannot be loaded, or reports nothing for a step, and, unless the install turns the link check off, when the tree on disk is not the one Yarn's model of the project gives.

#### Scenario: Plugin missing
- **WHEN** the plugin the install lists is not at its path
- **THEN** fetching fails before Yarn runs, naming the plugin's path

#### Scenario: Plugin that cannot be loaded
- **WHEN** the plugin throws as Yarn loads it
- **THEN** fetching fails, saying Yarn could not read the project, with Yarn's output

#### Scenario: Nothing reported
- **WHEN** Yarn runs the plan step's command, or completes the install, without the plugin writing its report
- **THEN** fetching fails, saying the plugin wrote no plan or no layout

#### Scenario: Lockfile Yarn cannot read
- **WHEN** the lockfile is not YAML the selected Yarn can read, or holds an entry the selected Yarn rejects
- **THEN** fetching fails, giving Yarn's reason

#### Scenario: Conditions Yarn cannot read
- **WHEN** a lockfile entry Yarn might leave out for the install's architectures has conditions the selected Yarn cannot evaluate
- **THEN** fetching fails, naming the entry, its conditions and Yarn's reason

#### Scenario: Yarn 1 lockfile, which Yarn reads as empty
- **WHEN** the lockfile was written by Yarn 1, which the selected Yarn reads as a lockfile without packages
- **THEN** fetching fails and says the lockfile is a Yarn 1 lockfile

#### Scenario: Layout as Yarn laid it out
- **WHEN** the project's layout is derived from the plugin's report of an install by the selected Yarn
- **THEN** its links are exactly the links Yarn wrote to disk, read back with readlink, and its packages every package directory Yarn wrote, platform packages Yarn disabled included

#### Scenario: Workspace that a link: dependency also names
- **WHEN** one workspace depends on another through `link:` and the other has dependencies of its own
- **THEN** the other workspace's dependency links are installed

#### Scenario: Listed workspace that Yarn does not take
- **WHEN** the install's `workspaces` lists a `package.json` that the selected Yarn does not take as a workspace of the project
- **THEN** fetching fails, naming it and the workspaces Yarn takes

#### Scenario: Scripts as Yarn reads them
- **WHEN** a workspace's `package.json` has a `scripts` entry whose value is not a string
- **THEN** that entry is not among the workspace's scripts, as the selected Yarn does not take it

#### Scenario: Every unreadable entry named
- **WHEN** the lockfile holds more than one entry the selected Yarn cannot read
- **THEN** fetching fails, naming each, with Yarn's reason

#### Scenario: Packages fetched as Yarn fetches them
- **WHEN** the declared architectures leave a conditional package disabled for the selected Yarn
- **THEN** its tarball is not fetched, and every package Yarn would fetch is

#### Scenario: Tree that is not Yarn's
- **WHEN** a dependency link of the installed tree is missing, points elsewhere, is not a link, or is one Yarn's model of the project does not give
- **THEN** fetching fails, naming each such link

#### Scenario: Link check turned off
- **WHEN** the install sets `verify_links = False` and the installed tree holds a dependency link Yarn's model of the project does not give
- **THEN** the link is taken as it is on disk and fetching succeeds, while an entry that is not a link still fails it

#### Scenario: Install that links nothing
- **WHEN** Yarn installs in a mode that does not link, such as `update-lockfile`
- **THEN** the plugin reports no layout and the install fails

#### Scenario: Tarball paths
- **WHEN** an `npm:` package with a scoped name is fetched
- **THEN** the loopback registry serves it at the path the selected Yarn requests it at, and at that path with `%2f` spelled `/`
