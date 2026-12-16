## ADDED Requirements

### Requirement: Project plugins

Installation SHALL load the Yarn plugins the project's `.yarnrc.yml` lists exactly as the selected Yarn loads them — a local plugin, whose file is in the project, only when `local_plugins` is set, and an external plugin, which Yarn would download from its `spec`, only when `external_plugins` is set, from a download the pin file pins by SHA-256 and Bazel fetches — and SHALL fail, naming the attribute, for a plugin whose kind is not enabled. Every network request a loaded plugin makes SHALL be answered only from a file the pin file pins for its URL, recorded by the pin target while Yarn resolves the project from its lockfile, and any other request SHALL fail the fetch, naming it.

#### Scenario: Local plugin not enabled
- **WHEN** the project's `.yarnrc.yml` lists a plugin committed in the project and `local_plugins` is not set
- **THEN** fetching fails and names `local_plugins`

#### Scenario: Pinned plugin request
- **WHEN** the pin target runs for a project whose plugin fetches a file while Yarn resolves the project
- **THEN** the pin file records the file's URL and the SHA-256 of its bytes

#### Scenario: Local plugin enabled
- **WHEN** `local_plugins` is set, and the pin file records the request the plugin makes, whose file Bazel can fetch without the network
- **THEN** the immutable install succeeds, with the dependency the plugin resolves installed

#### Scenario: Unpinned request
- **WHEN** a loaded plugin requests a URL the pin file does not record
- **THEN** fetching fails, naming the URL and the pin target

#### Scenario: Changed file behind a pinned request
- **WHEN** the file behind a pinned request changes and the pin target runs again
- **THEN** a fetch without the new bytes fails, and with them installs again

#### Scenario: Changed checksum
- **WHEN** a plugin's entry records a checksum its bytes do not have, the plugin local or external
- **THEN** fetching fails, naming the plugin

#### Scenario: External plugin
- **WHEN** the project's `.yarnrc.yml` lists a plugin with no file in the project and an http(s) `spec`
- **THEN** without `external_plugins` fetching fails naming it; with it and no pin, fetching fails naming the pin target; pinned, the install loads Bazel's download, with or without Yarn's download in the checkout

#### Scenario: Plugin outside the project
- **WHEN** the project's `.yarnrc.yml` lists a plugin at a path outside the project
- **THEN** fetching fails, naming the plugin, and the plugin is not loaded

#### Scenario: Plugin setting not carried
- **WHEN** the project's `.yarnrc.yml` sets a setting a loaded project plugin defines
- **THEN** fetching fails, naming the setting and the plugin

## MODIFIED Requirements

### Requirement: Host isolation

Installation SHALL give Yarn no configuration but the ruleset's own — built from the few settings it carries over from the project's `.yarnrc.yml`, and the project plugins it lists when enabled — SHALL NOT read from or write to the host's Yarn global folder, and SHALL NOT let Yarn reach any host but the loopback server.

#### Scenario: Configuration above the project
- **WHEN** the host user's home directory and every directory above the repository hold a `.yarnrc.yml` that points the registry at an unreachable address
- **THEN** installation succeeds

#### Scenario: Host global folder
- **WHEN** a consumer installs a project
- **THEN** nothing is created or modified under the host user's Yarn global folder

#### Scenario: Plugins and network settings in the project's configuration
- **WHEN** the project's `.yarnrc.yml` sets a proxy and `networkSettings` for another host, and, in another fetch, names a plugin outside the project that records when it is loaded
- **THEN** the first installation succeeds with no request reaching the proxy or that host, and the second fails naming the plugin, which is not loaded

#### Scenario: Settings that shape the install
- **WHEN** the project's `.yarnrc.yml` declares `packageExtensions` that add a dependency, and the lockfile was written with them
- **THEN** installation succeeds and the added dependency is linked

#### Scenario: Configuration read as Yarn reads it
- **WHEN** the project's `.yarnrc.yml` uses YAML that Yarn reads in a way its look does not show, such as an open quote after an anchor or a plain value ending in a no-break space
- **THEN** the settings carried over are exactly the ones Yarn would read from it

#### Scenario: Configuration that cannot be read
- **WHEN** the project's `.yarnrc.yml` is not YAML that Yarn can read
- **THEN** fetching fails, saying the file cannot be read as YAML
