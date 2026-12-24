## ADDED Requirements

### Requirement: An install reads only what decides it

Installation, the pin target and the offline production archives SHALL read, of each workspace's `package.json`, only the fields Yarn resolves, links and lays a project out by and those the consumer names in `manifest_fields`, and SHALL NOT be repeated for an edit that leaves those as they were. Where the install has `local_plugins` or `external_plugins` and not `project_manifests`, they SHALL read every `package.json` whole. A `package.json` the consumer names in `plugin_inputs` SHALL be read whole.

#### Scenario: A script edited
- **WHEN** the install projects its manifests, and a workspace's script changes, or a script is added
- **THEN** nothing is installed again, no archive is built again, and the script's next run is of the new one

#### Scenario: A script renamed
- **WHEN** the install projects its manifests, and a script a `yarn_run` names is renamed
- **THEN** the build fails naming the script the workspace does not have, and nothing is installed again

#### Scenario: Another field edited
- **WHEN** the install projects its manifests, and `sideEffects`, `exports`, `description` or the white space or the order of the top-level fields of a workspace's `package.json` changes
- **THEN** nothing is installed again and no archive is built again

#### Scenario: A field that decides the install
- **WHEN** a workspace's `version` changes
- **THEN** the next build installs again and builds each archive again

#### Scenario: A field the lockfile does not agree with
- **WHEN** a dependency is removed, or `dependenciesMeta` changed, and `yarn.lock` is not
- **THEN** the next build fails, as an install of the project does

#### Scenario: A field a plugin reads
- **WHEN** `project_manifests` is set and `manifest_fields` names a field and it changes in a workspace
- **THEN** the next build installs again and builds each archive again

#### Scenario: A manifest among the plugins' files
- **WHEN** `plugin_inputs` names a workspace's `package.json` and any field of it changes
- **THEN** the next build installs again

#### Scenario: A manifest given to an archive
- **WHEN** a manifest given through `manifests` for a workspace whose `package.json` the install projects differs from the project's in a field an install does not read
- **THEN** the archive is built, and an edit of that field does not build it again

#### Scenario: A manifest given in place of one the plugins read whole
- **WHEN** the install reads a workspace's `package.json` whole, and an archive is given a manifest for that workspace that differs from it at most by leaving dependencies out
- **THEN** the archive is built from the manifest as given, whole, and a plugin finds in it every field it has

#### Scenario: Another difference from one the plugins read whole
- **WHEN** that manifest differs in any other way, such as in a script
- **THEN** building the archive fails, naming the file and the field

#### Scenario: A plugin reads a field
- **WHEN** a project's plugin reads a field of a workspace's `package.json` while Yarn resolves, and the install has `local_plugins` or `external_plugins` and not `project_manifests`
- **THEN** the install, the pin target and each archive give it the field, and an edit of any field of a `package.json` repeats the install and each archive

#### Scenario: A plugin reads a field of a projected manifest
- **WHEN** the install sets `project_manifests`
- **THEN** the install, the pin target and each archive give the plugin the field where `manifest_fields` names it or `plugin_inputs` names the file, and otherwise it finds the field missing

#### Scenario: Further fields and no projection asked for
- **WHEN** an install sets `manifest_fields` and not `project_manifests`
- **THEN** the build fails naming `project_manifests`

## MODIFIED Requirements

### Requirement: Refetch on change

The installation SHALL be repeated when an input of the install declaration changes — a listed file, an attribute, the selected Yarn or Node.js, a field of a workspace's `package.json` that it reads, or the set of workspaces a `workspaces` pattern finds, wherever one could appear — and SHALL NOT be repeated otherwise while Bazel's caches are intact.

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
- **WHEN** a workspace's `package.json` is edited in a field an install reads
- **THEN** the next build installs again and takes the edit

#### Scenario: Edit to a workspace's own files
- **WHEN** a file inside a workspace that no `**` pattern reaches, or at the project root outside every pattern's directories, is added
- **THEN** nothing is installed again

#### Scenario: Writes Yarn's glob does not see
- **WHEN** files are written inside a directory whose name starts with `.`, or inside a `node_modules`, under a `**` pattern's tree
- **THEN** nothing is installed again
