## Context

The install repository rule runs `driver.js` twice: `plan`, which checks the project and chooses the tarballs to fetch, and `install`, which runs the pinned Yarn against a loopback registry and turns what it laid out into artifacts. Before this change `plan` ran in plain Node.js on the ruleset's own reading of the lockfile, and `install` derived the layout from Yarn's private records. This change moves every such question into the pinned Yarn, through the API Yarn publishes to plugins, and keeps only the ruleset's own policy outside it.

The rule this applies: reading a tool's documented output — the `node_modules` tree a linker writes, which is what Node.js resolves — is fine; reading its private state files (`.yarn/install-state.gz`, `node_modules/.package-map.json`, `node_modules/.yarn-state.yml`) or copying its internal functions is not, where a published API exists.

## Evidence

Runs on macOS arm64 (Darwin 27.2), Node.js 24.22.1, Yarn 4.18.0 (the pinned bundle, sources at `github.com/yarnpkg/berry` tag `@yarnpkg/cli/4.18.0`), 2026-12-15.

- **Loading.** `Configuration.find` (`packages/yarnpkg-core/sources/Configuration.ts`, `importPlugin`) requires a plugin listed under `plugins` in an rc file from its path with Node's own `require` (`miscUtils.dynamicRequire`, `realRequire`), so the plugin's module-level `require` loads the ruleset's sibling files; its factory is given a `require` that resolves to the running bundle's modules. A spike measured what that `require` gives: `@yarnpkg/core`, `@yarnpkg/fslib`, `@yarnpkg/parsers`, `@yarnpkg/cli`, `clipanion`, `semver`, `typanion` and every bundled `@yarnpkg/plugin-*` as a full namespace (`plugin-patch` → `patchUtils`, `plugin-npm` → `NpmSemverFetcher`, `plugin-pnpm` → `PnpmLinker`); not `@yarnpkg/nm` or `@yarnpkg/pnp`. A listed path that does not exist, with no `spec`, is a `UsageError` ("Missing source for the … plugin") before anything runs (`plugin_test.js`).
- **The hook.** `afterAllInstalled(project, options)` runs after the linkers with the live project, and not when the install fails (`Project.install`; `plugin_test.js`, "an install that fails runs no hook"). A hook that throws fails the install (seen while developing: `structUtils.devirtualizeLocator` throws on a non-virtual locator, and `yarn install` exited 1 with the hook's stack).
- **Not the command route after install.** `Project.restoreInstallState` silently re-resolves and rewrites the state when the lockfile's checksum differs from the state's (the spike, and `state.js`'s account), so a command reading the layout after the install could report a layout Yarn would not use. The layout is taken from the hook, inside the install that made it.
- **Locations.** `configuration.getLinkers().find(l => l.supportsPackage(pkg, {project}))` then `linker.findPackageLocation(pkg, {project, report})`, over `project.storedPackages` filtered by `project.accessibleLocators` (the non-virtual original of a package with peer dependencies is resolved but not installed, and `findPackageLocation` throws for it). For workspaces and `link:` targets it gives their directory.
- **The same layout as the private records.** On the spike's fixture (workspaces, a `link:` to a workspace, a patched package, two peer sets), the new `deriveLayout` over the hook's report and the old one over `.package-map.json` with its repair gave the same `packages`, `links`, `projectLinks`, `bins`, `dependencies` and `scopes`, and the hook's location → locator map equalled `installedLocators` over the install state (a comparison script, not kept). The test fixtures `esbuild_typescript`, `workspaces_peers` and `links` were installed again by the pinned Yarn with the plugin: the links the hook reports equal the golden `.links.tsv` (Yarn's links read back with readlink) exactly — 56, 16 and 3 — and its HARD locations equal the old `.package-map.json` store keys, 28, 6 and 0, including 24 platform packages Yarn disabled (`Project.disabledLocators`), which the pnpm linker still lays out. Those reports are the new `.layout.json` fixtures.
- **Reading the lockfile offline.** `Project.find` reads `yarn.lock` into `originalPackages`, `storedDescriptors`, `storedResolutions` and `storedChecksums`, and sets `lockFileChecksum`, without a cache, an install state or `node_modules`, and without the network (the plan runs with `enableNetwork: false` and no registry; `check_test.js` runs 64 cases so).
- **What Yarn reads without complaint.** `parseSyml` reads a Yarn 1 lockfile with the legacy grammar; `Project.find` then finds no `__metadata` and reads no package, without failing (`setupResolutions`: "Protects against v1 lockfiles"). `Project.find` also reads a lockfile entry's `resolution` without decoding it, so `is-number@npm:%ZZ` loads and only `structUtils.parseRange` throws on it.

## Goals / Non-Goals

Goals: every check the install makes of the project and every fact it takes about the installed layout comes from the pinned Yarn through its published API; the ruleset keeps its own policy, and where Yarn publishes nothing for a question, a small rule of its own, labelled so; the plugin fails closed; every refusal and its message stays, but where the message named the re-implementation; the repository stays reproducible, offline and behind the loopback registry.

Non-goals (later layers): the production and hoisted layouts (`production.js`, `.yarn-state.yml`), the run's install-state relocation and lockfile checksum (`state.js`'s run side, `yarn/private/run/`), the carrying of `.yarnrc.yml` (`yarnrc.js`, `syml.js` and js-yaml), workspace discovery, project plugins.

## Decisions

### A plugin of the ruleset's own, listed in the configuration the driver writes

`yarn/private/install/plugin.cjs` is a Yarn plugin. The driver already writes the configuration file nearest the project for every Yarn run (`installSettings`); it now lists the plugin there, by the absolute path of the ruleset's own file, as `plugins: [{path}]`. No environment variable carries it. `installSettings` takes every setting it might write explicitly — `loopback`, `architectures`, `plugin`, `layout` — each a string or `null`, and refuses an `undefined`, so that a run without the plugin is a decision at the call site, never a forgotten argument; a layout path without the plugin is refused too. The production focus and the hoisted run, outside this layer, pass `plugin: null`.

The plugin's module-level `require` is Node's, and loads `check.js`, the ruleset's policy; its factory's `require` gives Yarn's modules, which it passes to the policy as one object, `api`. So the policy runs on the pinned Yarn's functions, with no copy to drift, and the plugin file holds only the adapter.

Every output the plugin writes goes to a file the driver names on the command line (`--output`) or in the plugin's own setting (`rulesYarnLayoutPath`, declared by the plugin as an `ABSOLUTE_PATH` setting, default `null`, so an rc without it writes nothing), and carries `OUTPUT_VERSION`. The driver removes the file before the run, and `pluginOutput` refuses a missing file ("wrote no …, so Yarn did not run it", with Yarn's output) and an output of another version. Before Yarn runs, `load` refuses a plugin path that is not given or not there.

### The plan is Yarn's

`plan` copies the staged project into `<out>/plan`, writes the carried settings and the install's own (no registry, the plugin), and runs `yarn rules-yarn-plan --input <file> --output <file>`. The input is the install declaration's part (workspaces, patches, pins, build, name, Yarn version); the output is the refusals, or the tarballs to fetch with the paths Yarn requests each at. The repository rule passes the paths to the install step as `tarballPaths`, which the loopback server serves. Errors read before Yarn runs (the pin file, `package.json`, production and hoisted refusals) are reported with the plugin's, as before.

The cache key moved here from the install step: it is `Cache.getCacheKey(configuration)` for the configuration Yarn reads, carried `compressionLevel` included. The install step still has Yarn read the carried settings alone and layered and compare them, as before.

### The layout is the hook's

The install step lists the plugin and sets `rulesYarnLayoutPath` for its own `yarn install`. The hook reports:

- each package in `project.storedPackages` that is in `project.accessibleLocators`: its locator, the locator without its virtual part (`structUtils.devirtualizeLocator` when `isVirtualLocator`), its location from its linker's `findPackageLocation`, its link type, whether it is a workspace (`project.tryWorkspaceByLocator`), whether Yarn disabled it (`project.disabledLocators`), and its `bin` (`Package.bin`, as Yarn read it from the lockfile);
- every link in the `node_modules` of the root and each workspace, and in the `node_modules` beside each HARD location (the pnpm linker writes a package's dependencies at `<store>/<slug>/node_modules`, beside `<store>/<slug>/package`), each with its owner, name and resolved target; an entry that is not a link is refused;
- `nodeUtils.getArchitecture()` and `configuration.getSupportedArchitectures()`.

`deriveLayout` turns that into what the generated BUILD file needs. An installed package is a HARD location under `node_modules`; a project link is one whose target is a SOFT location outside `node_modules`; any other target is refused. Two packages at one HARD location, a HARD location elsewhere, a link whose owner is neither a workspace nor an installed package, and a link type other than HARD or SOFT are refused. The links are read per owner directory, so the case `withWrittenLinks` repaired — a `link:` dependency whose location is a workspace's directory, which overwrote the workspace's entry in `.package-map.json` — does not arise; its regression case in `layout_test.js` is kept.

From the report the driver also takes the location → locator map that `production.js` and the hoisted derivation match their locations against (a minimal adapter: `deriveProduction` and `deriveHoisted` are unchanged), the disabled packages a `build` name skips, the tarball each package may be extracted from (its devirtualized locator's, when that tarball was fetched), the libc for the reproducibility check, and the architectures recorded in `layout.json`.

### Each replacement

| Private dependency | Published API |
| --- | --- |
| `.yarn/install-state.gz`'s pnpm linker record, store directory → locator (`installedLocators`) | `Linker.findPackageLocation` over `project.accessibleLocators`, in the hook |
| `node_modules/.package-map.json` and its repair from the links (`withWrittenLinks`) | `findPackageLocation` for locations, the links on disk for dependencies |
| `LOCATOR_REGEX_STRICT`, `RANGE_REGEX`, `parseRange` copied from `structUtils.ts` | `structUtils.parseRange`, `tryParseLocator`, `stringifyLocator`, `stringifyIdent` |
| plugin-patch's `visitPatchPath` and `parseSpec`, copied | `patchUtils.parseLocator` (source, paths, parent), `patchUtils.isParentRequired` (relative paths); the rest is a gap, below |
| `NpmSemverFetcher.getLocatorUrl`, copied (`npmTarballPaths`) | `NpmSemverFetcher.getLocatorUrl` |
| `Cache.getCacheKey` with `YARN_CACHE_VERSIONS` (`cacheKeyErrors`) | `Cache.getCacheKey(configuration)` |
| tinylogic 2.0.0's grammar (`conditions.js`, `evaluate`, `isPackageCompatible`) | `structUtils.isPackageCompatible` |
| `Configuration.getSupportedArchitectures` and `getArchitectureSet`, copied (`architectureSet`) | `configuration.getSupportedArchitectures()` |
| `nodeUtils.getLibc`, copied (`getLibc`) | `nodeUtils.getArchitecture().libc`, reported by the hook |
| `Manifest.load`'s reading of `bin` (`binsOf`) | `Package.bin` |
| `Manifest.load`'s reading of `scripts` (`scriptNames`) | `workspace.manifest.scripts` of each of `project.workspaces`, reported by the hook |
| `structUtils.slugifyLocator` and `hashUtils.makeHash`, copied (`storePath`), and a manifest's name and version for a peer instance | the location from `findPackageLocation` and `structUtils.devirtualizeLocator` |
| `parseSyml` over js-yaml, and the lockfile's shape (`lockfile.js`, for the lockfile) | `parseSyml` from `@yarnpkg/parsers`, and `Project.find` |
| the lockfile's entries, keys and checksums read by hand (`selectTarballs`) | `project.originalPackages`, `storedResolutions`, `storedChecksums`, `Package.dependencies`, `dependenciesMeta`, `conditions` |

`state.js`'s `lockfileChecksum` (the run's check that the kept state matches the lockfile) is on the run side and stays for the run layer; the install side never used it. The install still keeps Yarn's install state for package-script runs (`keptInstallState`), unread but for the relocation the run needs, which is the run layer's.

### Gaps, kept as the ruleset's own policy

- **Patch paths.** Yarn exports no reading of a patch path's kind (`visitPatchPath` is private). `patchPathKind` in `check.js` is the ruleset's own: flags end at the last `!`; `patchUtils.isParentRequired` tells a relative path, which must be inside the declaring workspace; otherwise `builtin<name>` is Yarn's built-in patch, `~/` a path from the project root, anything else absolute and refused.
- **Yarn 1 lockfiles.** `parseSyml` reads one, and `Project.find` reads no package from it without failing. `isYarn1Lockfile` is the ruleset's own: a lockfile whose leading comment lines include `# yarn lockfile v1` is refused by name, and any lockfile without a `__metadata` mapping, or with an entry that is not a mapping, is refused before `Project.find`.
- **Conflict markers in `.yarnrc.yml`.** `configUtils.isConflictMarker` is not exported. `yarnrc.js`, outside this layer, keeps its own test for one, now labelled as such.
- **The host's libc in the module extension.** `host_of` in `extensions.bzl` reads the header of `/usr/bin/ldd`, because a module extension cannot run Yarn. That reading is the ruleset's own, now labelled as such; the driver holds the host it names against the libc Yarn's `nodeUtils.getArchitecture()` reports for the install (`reproducibility`), so the copy of `getLibc` that gave the driver its side is gone.
- **The second tarball path.** Yarn retries a tarball with `%2f` spelled `/` in a private method (`fetchFromNetwork`); the plan gives both paths and the loopback server answers both.
- **Which tarballs to fetch.** The rule — leave out only a conditional package with no checksum, reached only through optional dependencies, and incompatible — is the ruleset's, as before; every fact it reads is now Yarn's.

### The pin target

`pin.cjs` read the lockfile with `lockfile.js` and `check.js`'s copied parsers. It now runs the pinned Yarn with the plugin, `rules-yarn-lockfile`, on a copy of the lockfile in a scratch directory with a manifest of its own and only the plugin configured, so Yarn loads none of the project's plugins to read it. The pin entry's runfiles carry the plugin and `check.js` instead of js-yaml.

### Messages

Every refusal keeps its message but these, whose text named the re-implementation or its parser: `yarn.lock cannot be read as YAML: …` is `yarn.lock cannot be read by Yarn: <Yarn's reason>`; a lockfile `Project.find` rejects is `Yarn cannot read the project: <reason>`; `yarn.lock entry <e> has conditions "<c>" cannot be parsed at offset <n>` is `… has conditions "<c>", which Yarn cannot read: <reason>`; an `npm:` version `getLocatorUrl` refuses is `yarn.lock entry <e> names no tarball Yarn can fetch: <reason>` (new: the copy served it at a path Yarn would not request); a plugin that is missing, does not load or writes nothing has its own (above). New: a workspace listed in the install's `workspaces` that Yarn does not take as a workspace of the project (the root's `workspaces` does not reach it) is refused by the plan step, naming it and Yarn's workspaces; before, its scripts were read from its `package.json` regardless. The cache key mismatch is reported by the plan step, with any other refusal, instead of alone by the install step.

## Risks / Trade-offs

- The plan step now starts Yarn once (about 0.15 s per plan in `check_test.js`), and copies the staged project.
- The plugin's report reads the pnpm linker's output layout: links beside a store location in `<store>/<slug>/node_modules`. That is the tree Node.js resolves through, not a record, but its shape is the linker's; a linker that wrote it elsewhere would leave links unreported, and the derivation would then refuse the links it cannot place or give a dependency fewer packages. The integration tests hold the result to Yarn's own tree.
- `Package.bin` is what Yarn read from the lockfile, where before the installed `package.json` was read. For a patched package the lockfile's `bin` is the patched manifest's, which is what Yarn's own `.bin` links use (`scriptUtils.getWorkspaceAccessibleBinaries` reads `pkg.bin`).
- A peer-dependency instance of a patched package is now matched only to the patch's tarball, which is never fetched, so it is kept as an archive; before, its manifest's name and version could pick the unpatched tarball, which the extraction check then refused unless the patch changed no file.
