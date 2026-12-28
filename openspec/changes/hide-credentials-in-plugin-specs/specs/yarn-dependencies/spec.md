## ADDED Requirements

### Requirement: No message shows a credential of a plugin's spec
Every message of the install and of the pin target that names the `spec` of a plugin `.yarnrc.yml` lists SHALL show it without its user name and password, as a URL parser finds them, and without its query and fragment when a parameter there may carry a credential. The plugin SHALL be downloaded from, and its pin found by, the `spec` as the file has it. A message about a file that is not YAML SHALL say what is wrong and where, and SHALL give none of what the file holds. A message of the install about a pinned download SHALL show its URL without user name, password, query and fragment, and the name of the repository that holds it SHALL depend on none of them.

#### Scenario: The install refuses a plugin
- **WHEN** the install refuses a plugin whose `spec` carries a user name, a password and a token, because its kind is not enabled or no download of it is pinned
- **THEN** the message names the plugin and the `spec` without them, and nothing the build prints holds any of them

#### Scenario: An entry Yarn cannot load
- **WHEN** an entry has no path, or a `spec` that is not an http(s) URL, or a pinned download without the recorded checksum, and holds a credential in a URL
- **THEN** the message names the plugin, or the entry's number when it has no path or its path is a URL, and does not show the credential

#### Scenario: A pin for a spec that carries a token
- **WHEN** the pin file, edited by hand, pins the download of such a `spec`
- **THEN** the install downloads the plugin from the `spec` as the file has it, and loads it, and when the download fails its own message shows the URL without the token

#### Scenario: A file that is not YAML
- **WHEN** `.yarnrc.yml` is not YAML, and the fault or a line near it holds a credential
- **THEN** the install and the pin target name the fault, its line and its column, and show none of the file

#### Scenario: Two URLs that differ only in a password
- **WHEN** the pin file, edited by hand, pins one file, by its SHA-256, for two URLs that differ only in their password
- **THEN** both have one repository, whose name either URL alone would give, and which has the file as long as one of the URLs serves it
