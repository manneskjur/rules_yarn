## ADDED Requirements

### Requirement: Project plugins

Installation SHALL load the Yarn plugins the project's `.yarnrc.yml` lists exactly as the selected Yarn loads them — a local plugin, whose file is in the project, only when `local_plugins` is set, and an external plugin, which Yarn would download from its `spec`, only when `external_plugins` is set, from a download the pin file pins by SHA-256 and Bazel fetches — and SHALL fail, naming the attribute, for a plugin whose kind is not enabled. A pinned file SHALL be fetched only when the install uses it; one it needs whose URL now serves other bytes SHALL make the install's targets fail saying the pin is stale, with both digests, and naming the pin target, which SHALL still build; one Bazel cannot download at all SHALL fail the fetch saying so, keeping nothing, so that the next build tries again. Every network request a loaded plugin makes through Yarn's `httpUtils` with the install's configuration SHALL be answered only from a file the pin file pins for its URL, and any other request SHALL fail the fetch, naming it, in the install, a production focus and the hoisted run alike. The pin target SHALL pin exactly the requests Yarn makes when it resolves the project from its lockfile under the install's conditions answering only from what the pin target recorded under those conditions, and SHALL fail when that resolution makes a request it did not record, or when a request is made after Yarn finished resolving. The pin target SHALL download and run only the plugins the install would load under `local_plugins` and `external_plugins`; SHALL NOT run Yarn in the checkout, load a plugin of the project to read the developer's settings, or write to the checkout but the pin file; SHALL ask the registry with the developer's settings for the checkout, and make the plugins' downloads and recorded requests with only the developer's transport settings; and SHALL NOT write to the pin file a URL with a user name or password, or whose query or fragment holds a word that may name a credential.

#### Scenario: Local plugin not enabled
- **WHEN** the project's `.yarnrc.yml` lists a plugin committed in the project and `local_plugins` is not set
- **THEN** fetching fails and names `local_plugins`

#### Scenario: Pinned plugin request
- **WHEN** the pin target runs for a project whose plugin fetches a file while Yarn resolves the project, the developer's environment pointing the plugin elsewhere and their proxy and certificate authority the way to the host
- **THEN** the pin file records the URL the install requests and the SHA-256 of its bytes, fetched through that proxy, and nothing in the checkout but the pin file changes

#### Scenario: Request that fails while pinning
- **WHEN** a plugin's request fails while the pin target records, and the plugin recovers from it, as the Backstage plugin goes on with its fallback
- **THEN** the pin target fails, naming the request and why it failed, since Yarn makes it again when it resolves with only the recorded answers and the install would refuse it; when the plugin does not recover, so that Yarn cannot resolve the project, the pin target fails

#### Scenario: Request made in one run only
- **WHEN** a plugin makes a request while the pin target records that it does not make when Yarn resolves again with the recorded answers, as a fallback raced against a slow answer is
- **THEN** the pin target does not pin it and says so; a failed request of that kind is reported, not pinned

#### Scenario: Request made after resolution while pinning
- **WHEN** a plugin starts a request that Yarn does not wait for, after Yarn finished resolving while the pin target records
- **THEN** the request is refused and the pin target fails, naming it

#### Scenario: Request that cannot be pinned
- **WHEN** a plugin's request while the pin target records carries a body, headers of its own, a method other than `GET`, or a URL with a user name or password or a query or fragment holding a word such as `token`, `key`, `secret`, `sig`, `auth`, `pass`, `cred`, `session` or `jwt`
- **THEN** the pin target fails, naming the request and why, and pointing a credential at Bazel's credential helper; the same holds for a plugin's `spec` and a package's tarball URL

#### Scenario: Trust gate while pinning
- **WHEN** the pin target runs with neither `local_plugins` nor `external_plugins` set, or with a plugin listed whose kind the install refuses
- **THEN** it downloads no plugin and runs none of the project's plugins, records no request, and says why

#### Scenario: Stale pin repaired
- **WHEN** the pin file records a digest a pinned URL no longer serves
- **THEN** building the install's targets fails saying the pin is stale, with both digests, and naming the pin target, and the pin target builds and runs, pinning what the URL serves

#### Scenario: Local plugin enabled
- **WHEN** `local_plugins` is set, and the pin file, as the pin target wrote it, records the request the plugin makes, whose file Bazel can fetch without the network
- **THEN** the immutable install succeeds, with the dependency the plugin resolves installed, and the pinned download of the plugin's `spec`, which nothing needs, is not fetched

#### Scenario: Unpinned request
- **WHEN** a loaded plugin requests a URL the pin file does not record
- **THEN** fetching fails, naming the URL and the pin target

#### Scenario: Unpinned request after resolution, in a production focus, in the hoisted run
- **WHEN** a loaded plugin requests a URL the pin file does not record only once Yarn has installed, only in a production focus, or only in the hoisted run, and goes on when it is refused
- **THEN** fetching fails, naming the URL and the pin target, and the production entry or `hoisted`

#### Scenario: Changed file behind a pinned request
- **WHEN** the file behind a pinned request changes and the pin target runs again
- **THEN** while the host cannot be reached the fetch fails saying so, and the next build, with the host serving the new bytes, installs again with nothing forced

#### Scenario: Moved spec
- **WHEN** a committed plugin's `spec` comes to serve other bytes than the pin file pins for it
- **THEN** with `local_plugins` the install succeeds without fetching it; with `external_plugins` alone the fetch fails saying the pin is stale, or, with no download of the `spec` pinned, naming the missing pin and the pin target; pinned again, the pin target warns that the file is not what the `spec` serves, and the install refuses the file unless `local_plugins` is set

#### Scenario: Changed checksum
- **WHEN** a plugin's entry records a checksum its bytes do not have, the plugin local or external
- **THEN** fetching fails, naming the plugin

#### Scenario: External plugin
- **WHEN** the project's `.yarnrc.yml` lists a plugin with no file in the project and an http(s) `spec`
- **THEN** without `external_plugins` fetching fails naming it; with it and no pin, fetching fails naming the pin target; pinned, which downloads nothing into the checkout, the install loads Bazel's download

#### Scenario: Plugin outside the project
- **WHEN** the project's `.yarnrc.yml` lists a plugin at a path outside the project
- **THEN** fetching fails, naming the plugin, and the plugin is not loaded

#### Scenario: Plugin setting not carried
- **WHEN** the project's `.yarnrc.yml` sets a setting a loaded project plugin defines
- **THEN** fetching fails, naming the setting and the plugin

#### Scenario: Files a plugin reads
- **WHEN** `plugin_inputs` names a source file of the project, and, in another fetch, a `filegroup` and a file in another repository
- **THEN** the first is staged at its path in the install's copy of the project and the plugin reads it; the second fetch fails, naming `plugin_inputs` and each label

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
