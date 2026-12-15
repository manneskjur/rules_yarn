## Why

The install core decided what it checks and what it lays out from Yarn's private state and from copies of Yarn's code. It read the pnpm linker's record of where each package is out of `.yarn/install-state.gz` (a v8-serialised internal format), derived the layout from `node_modules/.package-map.json` (an internal record, which Yarn 4.18.0 writes with one entry per location, so the install had to repair it from the links on disk), and re-implemented in plain Node.js `structUtils.parseLocator`/`parseRange`, plugin-patch's `visitPatchPath`, `NpmSemverFetcher.getLocatorUrl`, `Cache.getCacheKey`, the tinylogic grammar behind `isPackageCompatible`, `nodeUtils.getLibc`, `Manifest`'s reading of `bin` and `scripts`, `structUtils.slugifyLocator` with `hashUtils.makeHash`, and `parseSyml` over its own fetched js-yaml. Each copy is a second definition that can drift from the pinned Yarn's, and each private file can change shape in any Yarn release without notice. The repository owner's rule: a private implementation is not acceptable where a published API exists.

Yarn publishes one: a plugin listed by path in a configuration file loads offline, and its factory is handed the running bundle's own `@yarnpkg/core`, `@yarnpkg/fslib`, `@yarnpkg/parsers`, `@yarnpkg/cli`, `clipanion` and every bundled `@yarnpkg/plugin-*` (a spike measured it, design.md, Evidence). Through it every question above has an answer from the pinned Yarn itself, but a few, which have no published API and stay as the ruleset's own, labelled policy (design.md, Gaps).

## What Changes

- A Yarn plugin of the ruleset's own, `yarn/private/install/plugin.cjs`, which the driver lists under `plugins` in the configuration file it already writes for Yarn. It gives Yarn a command, `rules-yarn-plan`, that reads the project with `Project.find` (the lockfile only: no cache, no install state, no network) before any install and applies the ruleset's refusals to what Yarn read; a command, `rules-yarn-lockfile`, that lists the lockfile's `npm:` entries for the pin target; and an `afterAllInstalled` hook that, when the configuration sets the plugin's own setting `rulesYarnLayoutPath`, writes the installed layout: each accessible package's locator, its location from its linker's `findPackageLocation`, its link type and `bin`, and the links the pnpm linker wrote, read from disk and each held to the link Yarn's dependency graph gives; it refuses an install that links nothing (`update-lockfile`).
- The plan step runs the pinned Yarn: lockfile reading, every protocol, patch, `link:`, workspace, pin, build and `packageManager` check and the cache key are computed there, and the tarballs to fetch, with the paths Yarn requests each at, are the ones Yarn's own lockfile-only resolution (`Project.resolveEverything`) leaves enabled for the declared architectures; the ruleset's own selection rule is removed. The cache key check moves from the install step to the plan, and comes from `Cache.getCacheKey`; `YARN_CACHE_VERSIONS` and the install repository's `cache_version` attribute are removed.
- The install step takes the layout from the hook. `node_modules/.package-map.json` is no longer read, nor its repair (`withWrittenLinks`); the store directory → locator map comes from the hook, not the install state; the tarball a package may be extracted from is its devirtualized locator's, not one recomputed from a store path.
- Fetching fails closed on the plugin: a missing plugin file fails before Yarn runs, a plugin Yarn cannot load fails with Yarn's reason, and a plugin that wrote no output, or an output of another version, fails naming it.
- Removed: `conditions.js`, `lockfile.js`, `sources.js`, `getLibc`, `binsOf`, `scriptNames`, `installedLocators`, `cacheKeyErrors`, `npmTarballPaths`, `parseLocator`/`parseRange`; the `.package-map.json` fixtures, which are replaced by the plugin's report of the same projects.
- Messages that named a re-implementation change: an unreadable lockfile is `yarn.lock cannot be read by Yarn: <Yarn's reason>`; each entry Project.find rejects, `yarn.lock entry "<key>" cannot be read by Yarn: <reason>`; unreadable conditions, `yarn.lock entry <e> has conditions "<c>", which Yarn cannot read: <reason>`. Every other refusal keeps its message.

Not in this change (later layers): `production.js` and `.yarn-state.yml` (production and hoisted layouts), `yarn/private/run/*` (the run's install-state relocation and its lockfile checksum), `yarnrc.js`'s carrying of `.yarnrc.yml` (which still parses with `syml.js` and the fetched js-yaml), workspace discovery and project plugins.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `yarn-dependencies`: a new requirement, "Yarn reads the project".

## Impact

- `yarn/private/install/`: `plugin.cjs` (new), `check.js` (rewritten over Yarn's API), `layout.js` (input is the plugin's report), `driver.js` (plan runs Yarn; install takes the hook's layout), `pin.cjs` (lists entries through the plugin), `state.js` (`installedLocators` removed), `repository.bzl` (plugin path, `tarballPaths`, no `cache_version`), `node_modules.bzl` (pin entry takes the plugin, not js-yaml), `BUILD.bazel`.
- `yarn/private/extensions.bzl`, `yarn/private/versions.bzl`: `cache_version` and `YARN_CACHE_VERSIONS` removed.
- Tests: `tests/install/check_test.js` runs every case through the plan step and the pinned Yarn; `plugin_test.js` (new); `layout_test.js` over the plugin's report; `driver_test.js` gains the fail-closed cases; `conditions_test.js`, `lockfile_test.js`, `sources_test.js` removed.
- README: what Yarn reads and the plugin.
