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
- [ ] 4.4 A reviewer without this conversation reviews the change. (The parent session.)
- [ ] 4.5 The full gate (`AGENTS.md`, "Before commit") and Linux. (The parent session.)
