## ADDED Requirements

### Requirement: An archive's action reads what the archive needs, once

The action of `yarn_production_archive` SHALL take, of the files of Yarn's cache, those that the dependencies of the workspaces it is of need on its platform, and those of their development dependencies only when the archive holds them. Besides those, it MAY take files Yarn reads whatever the archive holds, and those of the dependencies of a workspace that a package from the registry depends on. It SHALL open each once. The install SHALL NOT fail for a dependency that only an archive would resolve and that Yarn or the install refuses; an archive that needs it SHALL fail as it is analysed, naming the dependency, its manifest and the reason, unless `manifests` may leave it out. Any other error SHALL fail the install, and so SHALL a package without a file in Yarn's cache, but for a directory (`link:`, `portal:`), a workspace, and a package of no declared platform.

#### Scenario: Another workspace's packages

- GIVEN a package that only another workspace depends on, in its own manifest
- WHEN an archive of one workspace is analysed
- THEN its action does not take that package's cache file

#### Scenario: Development dependencies

- GIVEN a workspace with a development dependency
- WHEN an archive of it is analysed, with and without `production = False`
- THEN its action takes that dependency's cache file only with it

#### Scenario: One name in both

- GIVEN a workspace whose dependency and development dependency of one name have different ranges, both in `yarn.lock`
- WHEN an archive of it is built, with and without `production = False`
- THEN its action takes the cache file of the package the archive holds, and the archive is built

#### Scenario: A dependency from `packageExtensions`

- GIVEN `packageExtensions` that give a workspace a dependency
- WHEN an archive is built, of that workspace or of another
- THEN its action takes that dependency's cache file, which Yarn needs either way, and the archive is built

#### Scenario: A workspace that `resolutions` replaces

- GIVEN a workspace that depends on another, and `resolutions` that send that dependency to a package from the registry
- WHEN an archive of the first is built
- THEN its action takes the cache files the second's dependencies need, since Yarn resolves those, and the archive is built

#### Scenario: A hidden dependency that cannot be resolved

- GIVEN a workspace whose dependency has a range Yarn refuses, and a development dependency of the same name with one it does not
- WHEN the project is installed
- THEN the install succeeds, as it does without `production_cache`

#### Scenario: An archive that needs a refused dependency

- GIVEN that project
- WHEN an archive of that workspace without its development dependencies is analysed
- THEN it fails, naming the dependency, the workspace's manifest and Yarn's reason

#### Scenario: A refused dependency left out

- GIVEN that project, and `manifests` that give the workspace one without the dependency
- WHEN the same archive is built
- THEN it is built

#### Scenario: A plugin that fails on a hidden dependency

- GIVEN a project plugin that throws an error of its own, not a refusal, for a hidden dependency
- WHEN the project is installed
- THEN the install fails with that error

#### Scenario: A missing cache file

- GIVEN a package that Yarn's cache should have and has no file for
- WHEN the project is installed
- THEN the install fails, naming the package

#### Scenario: Every workspace

- WHEN an archive that names no workspace is analysed
- THEN its action takes the cache files every workspace needs, and is built

#### Scenario: A cache file is opened once

- WHEN an archive is written
- THEN each cache file the action was given has been opened once
