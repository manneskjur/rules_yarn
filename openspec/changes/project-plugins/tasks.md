## 1. Plan

- [x] 1.1 The rules, from the repository owner: published Yarn API only; upstream conventions fully, no hand-kept lists; trust-changing options off; fail closed; generic. Verified by this change's proposal and design.
- [x] 1.2 Spike: Yarn 4.18.0's `Configuration.find` plugin loading; `wrapNetworkRequest` recording and serving the real Backstage plugin's manifest request; `yarn plugin import` of the real plugin (design.md, Evidence).

## 2. Tests first

- [x] 2.1 `tests/install/project_plugins_test.js`: local, external, legacy, non-list and marked `plugins`; outside, unloadable and checksum refusals; the hook's answers, refusals and loopback pass-through reaching no network; recording by URL and SHA-256, and a failed request; the plan answering pinned requests, failing on an unpinned one, and refusing an uncarried plugin setting.
- [x] 2.2 `tests/integration/install_plugins_test.sh`, with the real Backstage Yarn plugin: pinning the manifest request; `local_plugins` off refused; an unpinned request refused; an offline immutable install; a request a second plugin makes only after resolution, and recovers from, refused by the install; a changed manifest refused, then refetched; a changed local checksum refused; `external_plugins` off and unpinned refused; pinned, from the checkout's download and without it; a changed external checksum refused; a modified file refused without `local_plugins`.
- [x] 2.3 `install_host_test`: a plugin outside the project refused unloaded; network settings still unseen.

## 3. Implementation

- [x] 3.1 `check.js` `projectPlugins`; `plugin.cjs` `rules-yarn-plugins`, `rules-yarn-record`, `wrapNetworkRequest`, `rulesYarnRequests`, the plan's plugin-setting refusal.
- [x] 3.2 `driver.js` `plugins`, `installSettings` (`projectPlugins`, `requests`), the refused-request checks in every run; `pin.cjs` external downloads and recording.
- [x] 3.3 `repository.bzl` classification, staging, watches, refusals, `plugin_inputs`; `pinned_file.bzl`; `extensions.bzl` attributes and the pin file's sections.
- [x] 3.4 README "Project plugins", guarantees, attribute table; attribute docs.

## 4. Verification

- [x] 4.1 `bazel test //tests/install/...` on macOS arm64.
- [x] 4.2 `install_plugins_test` and `install_host_test` on macOS arm64; `e2e/install` `bazel test //...`.
- [x] 4.3 Guards seen red by reverting each alone (listed in the change's report).
- [x] 4.4 A reviewer without this conversation reviews the change: nine findings, resolved in section 5.
- [ ] 4.5 The full gate (`AGENTS.md`, "Before commit") and Linux. (The parent session.)

## 5. Review findings

- [x] 5.1 Pinned downloads fetched only when used; `yarn_pinned_file` fails naming the stale pin and the pin target.
- [x] 5.2 Recording under the install's conditions in a staged copy, the developer's transport settings lent to the recorder only; nothing written to the checkout; the refusal says what is true.
- [x] 5.3 Only successful requests recorded; a failed one reported; resolution failing fails the pin.
- [x] 5.4 Every http(s) `spec` pinned; a local file that differs warned about.
- [x] 5.5 URLs carrying credentials refused, pointing at Bazel's credential helper.
- [x] 5.6 The README and spec scoped to what the hook sees; "What the gate does not isolate".
- [x] 5.7 Tests for the production and hoisted refusals, body and header refusals serving and recording, `installSettings`' invariants, `pinned_files` and its collision.
- [x] 5.8 `spec`/`checksum` as Yarn takes them; a directory refused; `plugin_inputs` outside the project or not a file refused; a late request refused cleanly; plugin downloads through Yarn's transport settings; spec scenarios for `plugin_inputs` and the production and hoisted refusals.
- [x] 5.9 Each new guard seen red by reverting it alone (listed in the change's report).

## 6. Second review

- [x] 6.1 A stale pin repairable: `yarn_pinned_file` writes `failure` instead of failing, the install turns it into its error targets, and the pin target still builds; the integration test fully offline, with a stale pin repaired with downloads blocked.
- [x] 6.2 Pins checked by construction: the pin target resolves again serving only what it recorded, fails on a refusal, drops what that never requests; a request made after resolution fails the pin.
- [x] 6.3 The trust gate held to at pin time; the developer's settings read from a Yarn in a scratch directory loading no rc plugin; registry questions through `npmHttpUtils`; no global `fetch`.
- [x] 6.4 The spec, design and comments say what the code does.
- [x] 6.5 The merge's lockfile message asserted; `workspaces_test`'s `installSettings` call given the layer-3 fields.
- [x] 6.6 Credential detection by words, failing closed, applied to tarball URLs too; documented as best-effort.
- [x] 6.7 A local plugin's missing pin named by the install with the pin target.
- [x] 6.8 Unit tests for the pin target's guards; `TRANSPORT` justified and its drift failing loudly.
- [x] 6.9 Each new guard seen red by reverting it alone (listed in the change's report).

## 7. Third review

- [x] 7.1 The pin target in a repository of its own, `@<name>_pin`, depending on no pinned file; `yarn_pinned_file` fails on any download failure, naming the URL, the digest and the pin target, keeping nothing; the integration test builds the pin target while the install's pinned download fails, then repairs it.
- [x] 7.2 Byte-stable pins: a URL recorded with two digests refused; every recorded URL downloaded again as a plain `GET` and refused when its bytes differ.
- [x] 7.3 Every recorded request pinned, the union of the recording.
- [x] 7.4 Registry questions with the plugins the install admits loaded from the staged files; the developer's `YARN_PLUGINS` kept; tests for `npmScopes` registry selection, a scope's token and a plugin's authentication.
- [x] 7.5 The developer's Yarn refused a scratch directory inside the checkout or with another rc file above it; comments say the home rc's plugins run.
- [x] 7.6 A test for the tarball-URL credential refusal.
- [x] 7.7 Credential detection by parameter-name tokens, decoded until stable, and by the developer's credential values; `.netrc` through `get_auth` for pinned files and tarballs.
- [x] 7.8 Each new guard seen red by reverting it alone (listed in the change's report).

## 8. Fourth review

- [x] 8.1 Credential words matched as substrings of each parameter name, decoded until stable; names only, never values; no exception list.
- [x] 8.2 Every URL in a message or warning redacted — user name and password, credential-named parameters' values, secret values raw, escaped or decoded — and each URL in a failure message; whole-message tests.
- [x] 8.3 Secret settings found by walking `configuration.settings` for `SettingsType.SECRET`, into maps and shapes, with the admitted plugins loaded; no hand-kept list.
- [x] 8.4 One `project_stage` in stage.bzl for the install and the pin repository: the staged pairs and the refusals, written to `pin_config.json`; integration tests that the pin target and the install refuse alike.
- [x] 8.5 Required and optional pinned requests, by whether the check requested them; an optional answer's failure fails nothing, and a request for one is refused naming the URL and how to fetch it again.
- [x] 8.6 The re-download described as a short-term reproducibility check through Yarn's client; a transport failure says so.
- [x] 8.7 The README says admitted plugins run with the developer's full environment when pinning; the spec no longer says the pin target loads no project plugin to read settings.
- [x] 8.8 "Upgrading from 0.2.0" in the README.
- [x] 8.9 `YARN_RC_FILENAME` and `YARN_PLUGINS` read without regard to case; a developer plugin named as a project plugin refused.
- [x] 8.10 The stale-or-unreachable diagnosis in `yarn_pinned_file`'s message; the secrets file 0600; the harness checks the temporary directory's ancestors; an integration test of the scratch-directory refusal.
