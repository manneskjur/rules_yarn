## ADDED Requirements

### Requirement: The project's files by default

An install SHALL take the `yarn.lock`, the pin file `yarn_pins.json` and the `.yarnrc.yml` beside the project's `package.json` when the declaration names no other, and SHALL refuse, rather than ignore, what it would then miss inside its Bazel repository.

#### Scenario: Only package.json named
- **WHEN** an install names only `package_json`, and the project has a lockfile, settings with `packageExtensions` and a patch
- **THEN** the pin target writes `yarn_pins.json` beside it, and the install applies the settings and the patch

#### Scenario: No lockfile
- **WHEN** there is no lockfile where the declaration, or the default, says
- **THEN** the install and the pin target each fail, naming the file and `lockfile`

#### Scenario: Settings that come and go
- **WHEN** the default `.yarnrc.yml` is deleted, or appears
- **THEN** the next build installs again

#### Scenario: Plugins in the default settings
- **WHEN** the default `.yarnrc.yml` lists a Yarn plugin whose kind is not enabled
- **THEN** fetching fails, naming the attribute that enables it

#### Scenario: Settings above the project
- **WHEN** `yarnrc` is not given, and a directory above the project, up to the root of its Bazel repository, has a `.yarnrc.yml`
- **THEN** the install and the pin target each fail, naming that file and the project's own, whether or not the project has one, and succeed once `yarnrc` names the file to use

#### Scenario: Settings that name another lockfile
- **WHEN** the `.yarnrc.yml` the install takes sets `lockfileFilename` to another file than the install's lockfile, and a `yarn.lock` is there
- **THEN** the install and the pin target each fail, naming both files

#### Scenario: A named settings file that is missing
- **WHEN** `yarnrc` names a file that does not exist
- **THEN** the install and the pin target each fail, naming the file and `yarnrc`

### Requirement: The archive's Yarn is the install's

A production archive SHALL be made by the Yarn that made its install, and an archive of an install without `production_cache` SHALL fail, naming that attribute.

#### Scenario: Install without the cache
- **WHEN** an archive names the `:production_inputs` of an install without `production_cache`
- **THEN** building it fails, naming the install and `production_cache`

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
- **WHEN** a `patch:` entry refers to a patch file in the project
- **THEN** installation succeeds with nothing else naming the file, an edit of the file installs again, and without the file fetching fails, naming it and the entry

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

### Requirement: Project plugins

Installation SHALL load the Yarn plugins the project's `.yarnrc.yml` lists exactly as the selected Yarn loads them — a local plugin, whose file is in the project, only when `local_plugins` is set, and an external plugin, which Yarn would download from its `spec`, only when `external_plugins` is set, from a download the pin file pins by SHA-256 and Bazel fetches — and SHALL fail, naming the attribute, for a plugin whose kind is not enabled. A pinned file SHALL be fetched only when the install uses it, through Bazel's downloader with the credentials a credential helper or `.netrc` gives its host; one it needs that Bazel cannot fetch by its pinned SHA-256 SHALL fail the fetch, naming the URL, the pinned digest, the pin target and whether its URL now serves other bytes or cannot be downloaded at all, keeping nothing, so that the next build tries again; the exception is a request's answer the pin file marks optional, whose failure SHALL fail nothing and SHALL leave the answer unserved. The pin target SHALL be in a repository of its own, `@<name>_pin`, that depends on no file the pin file pins, so that it builds whatever the pin file says. Every network request a loaded plugin makes through Yarn's `httpUtils` with the install's configuration SHALL be answered only from a file the pin file pins for its URL and Bazel fetched, and any other request SHALL fail the fetch, naming it — a request for an optional answer Bazel could not fetch naming why and how to fetch it again — in the install, a production focus and the hoisted run alike. The pin target SHALL pin every request Yarn makes when it resolves the project from its lockfile under the install's conditions — as required when resolving again answering only from what it recorded makes it, and as optional otherwise — and SHALL fail when resolving again answering only from what it recorded makes a request it did not record, when a request is made after Yarn finished resolving, when one URL returns different bytes to two requests of one recording, or when downloading a recorded URL again, as a short-term reproducibility check through Yarn's client, a plain `GET` with the developer's transport settings, returns other bytes than were recorded; a transport failure of that download SHALL fail the pin saying it was one, and to run the pin target again. The pin target SHALL download and run only the plugins the install would load under `local_plugins` and `external_plugins`; SHALL NOT run Yarn in the checkout, load a plugin of the project to read the developer's transport settings, load a plugin the install does not admit, or write to the checkout but the pin file; SHALL ask the registry, and read the developer's secret settings, with the developer's settings for the checkout and the project's plugins the install admits loaded from the files the install stages — those plugins then running with the developer's full environment and credentials, ungated — and make the plugins' downloads and recorded requests with only the developer's transport settings; SHALL stage exactly the files, and refuse exactly the lockfile, settings file, `plugin_inputs` and workspaces, that the install stages and refuses, with the install's own code, but for the patches, which resolving the project from its lockfile does not read; SHALL refuse to start Yarn in a scratch directory inside the checkout or with an rc file above it other than the developer's home one, reading Yarn's environment variables without regard to case; SHALL keep the developer's `YARN_PLUGINS`, refusing one with the name of a project plugin; SHALL NOT write to the pin file a URL with a user name or password, a query or fragment parameter whose name holds a word that may name a credential, or the value of any setting Yarn declares a secret; and SHALL redact those, and every such value, from every URL it or the install shows.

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
- **THEN** the pin target pins it all the same, marked optional, since the install's run may make it; a failed request of that kind is reported, not pinned

#### Scenario: Optional answer Bazel cannot fetch
- **WHEN** the pin file marks a request's answer optional and Bazel cannot fetch it
- **THEN** an install that does not make the request succeeds, and one that makes it fails, naming the URL, why Bazel could not fetch it, and how to fetch it again; an answer the pin file does not mark optional fails the fetch

#### Scenario: Answer that is not reproducible
- **WHEN** a URL returns different bytes to two requests while the pin target records, or other bytes when the pin target downloads it again as a plain `GET` through Yarn's client
- **THEN** the pin target fails, naming the URL and the digests; when that download fails instead, the pin target fails saying it was a transport failure, and to run it again

#### Scenario: Request made after resolution while pinning
- **WHEN** a plugin starts a request that Yarn does not wait for, after Yarn finished resolving while the pin target records
- **THEN** the request is refused and the pin target fails, naming it

#### Scenario: Request that cannot be pinned
- **WHEN** a plugin's request while the pin target records carries a body, headers of its own, a method other than `GET`, or a URL with a user name or password, a query or fragment parameter whose name holds a word such as `auth`, `bearer`, `cred`, `jwt`, `key`, `pass`, `pwd`, `secret`, `session`, `sig` or `token` anywhere (`apitoken`, `clientsecret`), however often escaped, or the value of any setting Yarn declares a secret, a plugin's own included
- **THEN** the pin target fails, naming the request, redacted, and why, the setting but not its value, and pointing a credential at Bazel's credential helper or `.netrc`; the same holds for a plugin's `spec` and a package's tarball URL, and a parameter's value alone, such as `?text=author:x`, is not refused

#### Scenario: Staging refused alike
- **WHEN** a `plugin_inputs` file is outside the project, the lockfile or a file named in `yarnrc` is missing, a `plugin_inputs` label is not a source file, or a workspace pattern reaches outside the project
- **THEN** the install and the pin target each refuse it, with the same message under the install's heading

#### Scenario: Registry authentication from the developer and the project's plugins
- **WHEN** the developer's settings give a scope its own registry and token, and a project plugin the install admits authenticates requests to the default registry
- **THEN** the pin target asks each registry with its authentication, and without the plugin the registry that needs it refuses

#### Scenario: Unsafe scratch directory
- **WHEN** the temporary directory is inside the checkout, or has an rc file above it other than the developer's home one, by `.yarnrc.yml` or the name `YARN_RC_FILENAME` gives in any case
- **THEN** the pin target refuses to start Yarn there, naming the directory and what to do

#### Scenario: Trust gate while pinning
- **WHEN** the pin target runs with neither `local_plugins` nor `external_plugins` set, or with a plugin listed whose kind the install refuses
- **THEN** it downloads no plugin and runs none of the project's plugins, records no request, and says why

#### Scenario: Stale pin repaired
- **WHEN** the pin file records a digest a pinned URL no longer serves
- **THEN** fetching the install fails naming the URL, the pinned digest and the pin target, keeping no file, and the pin target, in its own repository, builds and runs, pinning what the URL serves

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
- **THEN** while the host cannot be reached the fetch fails naming the URL, the digest and the pin target, which still builds, and the next build, with the host serving the new bytes, installs again with nothing forced

#### Scenario: Moved spec
- **WHEN** a committed plugin's `spec` comes to serve other bytes than the pin file pins for it
- **THEN** with `local_plugins` the install succeeds without fetching it; with `external_plugins` alone the fetch fails naming the URL, the pinned digest and the pin target, or, with no download of the `spec` pinned, naming the missing pin and the pin target; pinned again, the pin target warns that the file is not what the `spec` serves, and the install refuses the file unless `local_plugins` is set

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
