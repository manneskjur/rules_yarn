## 1. Plan

- [x] 1.1 The rule, from the repository owner: no private implementation where a published API exists; reading a tool's documented output is fine, its private state files or copies of its internal functions are not. Scope of this layer: the install core (`yarn/private/install/`), not production, hoisted, the run, `.yarnrc.yml` carrying, workspace discovery or project plugins.
- [x] 1.2 Spike, before code (design.md, Evidence): a plugin listed by path loads offline and is given the bundle's modules; `afterAllInstalled` runs after linking and not after a failed install; `findPackageLocation` over `accessibleLocators`; `Project.find` reads the lockfile offline; the three gaps with no published API.

## 2. Tests first

- [x] 2.1 `tests/install/check_test.js`: every refusal and the tarball choice through the driver's plan step and the pinned Yarn (64 cases), the cases of `lockfile_test.js` and `conditions_test.js` among them, and the messages that change.
- [x] 2.2 `tests/install/plugin_test.js`: the hook's report of an install by the pinned Yarn against the links on disk; nothing written without a layout path, nor after a failed install; a missing plugin stops Yarn; a plugin without the hook leaves no layout, which is refused; each workspace's scripts as Yarn read them; the lockfile command's list.
- [x] 2.3 `tests/install/driver_test.js`: a missing plugin, a plugin Yarn cannot load, a plugin that writes no plan, and the output's presence and version.
- [x] 2.4 `tests/install/layout_test.js` over the plugin's report of `esbuild_typescript`, `workspaces_peers` and `links`, installed again by the pinned Yarn with the plugin, against the golden `.links.tsv`; the `withWrittenLinks` regression case kept; the new refusals.

## 3. Implementation

- [x] 3.1 `plugin.cjs`: `rules-yarn-plan`, `rules-yarn-lockfile`, the `afterAllInstalled` hook and `rulesYarnLayoutPath`.
- [x] 3.2 `check.js` over Yarn's API; `conditions.js`, `lockfile.js`, `sources.js` removed.
- [x] 3.3 `layout.js` over the plugin's report; `binsOf` and `withWrittenLinks` removed.
- [x] 3.4 `driver.js`: the plan runs Yarn; the install lists the plugin and takes the hook's layout; `getLibc` and the cache key re-implementation removed; `installSettings` with every setting explicit; `scriptNames` removed, each workspace's scripts taken from the hook. `state.js`: `installedLocators` removed.
- [x] 3.5 `repository.bzl`, `extensions.bzl`, `versions.bzl`: the plugin's path, `tarballPaths`; `cache_version` and `YARN_CACHE_VERSIONS` removed.
- [x] 3.6 `pin.cjs` and the pin entry: the lockfile's entries through the plugin.
- [x] 3.7 README.

## 4. Verification

- [x] 4.1 `bazel test //tests/install:all` on macOS arm64: 14 of 14 pass (`check_test` 64 of 64).
- [x] 4.2 `bazel test` of `//tests/integration:install_targets_test`, `install_workspaces_test`, `install_tarballs_test`, `install_refusals_test`, `install_reproducible_test`, `production_test`, `hoisted_test`, `install_pin_file_test` and `run_scripts_test` on macOS arm64: 9 of 9 pass, on the plugin commit and again on the scripts follow-up.
- [x] 4.3 Each new guard seen red by reverting it alone, failing its own case: the plugin missing, the plugin's output missing and of another version, Yarn's plan status, `installSettings`' explicit arguments and layout-needs-plugin, `isYarn1Lockfile`, the listed workspace Yarn does not take, and `deriveLayout`'s HARD-outside-`node_modules`, shared location, link type, link owner and unknown target. The `$` of `patchPathKind`'s `builtin<name>` test stays green reverted: Yarn's `patchUtils.isParentRequired` already reads `builtin<x>/…` as relative, so the case is refused as outside the project before the test runs (moving the loose test ahead of Yarn's turns its case red).
- [ ] 4.4 A reviewer without this conversation reviews the change. (The parent session.)
- [ ] 4.5 The full gate (`AGENTS.md`, "Before commit") and Linux. (The parent session.)

## 5. Review fixes

- [x] 5.1 Tarball selection from Yarn: `Project.resolveEverything({lockfileOnly: true})` in the plan, then the stored resolutions Yarn's fetch step takes (not virtual, not in `disabledLocators`); the ruleset's own selection rule removed. `check_test.js` fixtures made consistent with what Yarn writes (each workspace's manifest from its lockfile entry; the fsevents root entry as Yarn 4.18.0 writes it, `npm:~2.3.2`; the alias entry keyed by its alias), since Yarn now resolves them.
- [x] 5.2 Every dependency link held to Yarn's model in the hook (missing, extra, elsewhere, not a link, a missing directory); `plugin_test.js` installs from the fixture registry (store, alias, cycle, peer instances at two locations, disabled platform packages, a virtual workspace) and holds the report to readlink over every `node_modules`; a tamper plugin listed before rules_yarn's breaks the tree after linking, once per kind.
- [x] 5.3 The hook refuses any install mode but the default and `skip-build`; `update-lockfile` tested.
- [x] 5.4 `installSettings` refuses `architectures` left unsaid or not a mapping.
- [x] 5.5 Messages: a patch path as written (`~/`); a patch Yarn cannot read said so; every entry `Project.find` cannot read named, each read alone; the install step's layout failure as a clean message.
- [x] 5.6 Claims: README narrowed to the pnpm layout; `host_of` reworded; Yarn 1 and no-`__metadata` from `project.lockfileLastVersion`, `isYarn1Lockfile` and `readLockfile` removed.
- [x] 5.7 `layout_test.js` takes its links from the golden `.links.tsv` readlink recordings; the `.layout.json` fixtures hold no links; each fixture case names its witness.
- [x] 5.8 `bazel test //tests/install:all` on macOS arm64: 14 of 14 pass (`check_test` 67, `plugin_test` 13, `driver_test` 27, `layout_test` 26 cases). `bazel test` of the integration targets `hoisted`, `install_builds`, `install_downloader`, `install_fetching`, `install_host`, `install_pin_file`, `install_refusals`, `install_reproducible`, `install_tarballs`, `install_targets`, `install_workspaces`, `production_refusals`, `production` and `run_scripts`: 14 of 14 pass.
- [x] 5.9 Each new guard seen red by reverting it alone, failing its own case: disabled packages left out of the tarballs, the lockfile-only resolution, each of the four link refusals and their throw, the install-mode refusal, `installSettings`' architectures, the install step's clean layout message, Yarn 1 and no-`__metadata` by `lockfileLastVersion`, every unreadable entry, the unreadable-patch message, the patch path as written, and an unmakeable declaring locator.

## 6. Switchable link check

- [x] 6.1 `yarn.install`'s `verify_links` (default `True`), mandatory on the repository rule, carried by the driver (refused when missing) to the plugin's own `BOOLEAN` setting `rulesYarnVerifyLinks` (default `true`); `installSettings` requires it whenever the layout is written.
- [x] 6.2 `plugin_test.js`: off, an extra link is reported as on disk and the install succeeds; off, an entry that is not a link is still refused; unset, the plugin's default checks. `driver_test.js`: the setting required with a layout and refused without one; a driver configuration without it refused.
- [x] 6.3 README "Link check", the attribute docs, design.md "The link check is switchable".
