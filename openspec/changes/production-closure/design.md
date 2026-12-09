## Context

An install lays out every dependency of the project with Yarn's pnpm linker, each store package a directory artifact and each link a symlink artifact with Yarn's relative target (`ctx.actions.declare_symlink` and `ctx.actions.symlink(target_path = …)`, `node_modules.bzl`). Its targets serve Bazel's own work: tests, builds and package scripts. The install driver keeps Yarn's install state, whose pnpm linker record maps each store path to its locator (`locatorByPath`).

The consumer this change is for is Oja's Backstage image. Its Dockerfile (`app/infra/backstage/Dockerfile`, stages `deps-prod` and `deps-tree`) copies the skeleton `backstage-cli` writes for the backend, runs `YARN_ENABLE_SCRIPTS=false yarn workspaces focus --all --production` over it with the project's `nodeLinker: node-modules`, and copies `node_modules/` and `packages/*/node_modules` to `/app`. The skeleton is the root `package.json`, `yarn.lock` and the packed manifest of every workspace the backend reaches through `dependencies` and `optionalDependencies` (`resolveLocalDependencies` and `PackageGraph`, `@backstage/cli-node`), stopping at a `bundled` package, whose manifest has those fields and `devDependencies` and `peerDependencies` deleted (`createDistWorkspace.cjs.js`, `@backstage/cli-module-build`). The image is built with rules_img 0.3.28 on Linux x86-64. The consumer wants each package as an artifact with its install path, and decides layers itself.

## Evidence

All runs 2026-12-10, macOS arm64, Node.js 24.21.0 (the rules_nodejs toolchain's), Yarn 4.18.0 (`yarn-4.18.0.cjs`, SHA-256 `fb8b1d20…`), on a copy of the Backstage project's `package.json`, `yarn.lock` (31,488 lines, 2,785 entries) and its 46 workspaces' manifests only, `YARN_ENABLE_SCRIPTS=0`. Scripts in `/tmp/prodspike/tools` (not committed); the plan review's own experiments are in `/tmp/rv-prod`.

- Full install, pnpm linker, `install --immutable --mode=skip-build`: 3,077 store directories. `focus backend --production`, pnpm linker: 1,061 store directories, 3,836 links, `yarn.lock` unchanged, 8.3 s with a warm global cache.
- The production closure computed from the full install's `node_modules/.package-map.json` (the backend's and each reached workspace's `dependencies` and `optionalDependencies`, then every store package's edges) is not Yarn's: 1,121 store directories, 76 of them absent from the real focus and 16 of the real focus's absent from it. The first difference traced: `@backstage/plugin-catalog-node` 2.2.6 has an optional peer `@backstage/backend-test-utils`, which `packages/signoz-backend` satisfies from its `devDependencies`; the full install's virtual instance links it, and through it `@types/jest`, `expect` and Jest's tree. The real focus has no dev dependency to satisfy it, so its virtual instances (`@backstage-backend-defaults-virtual-94baedcf8d` against the full install's `…-8cf11fca0a`, and others) have other hashes.
- Production selection is global, not per workspace: changing the backend's `app` dependency from `link:../app` to `workspace:^` brought 2,633 store directories and retargeted 35 links of packages both trees share (virtual instances resolved anew).
- `link:` does not carry the target's dependencies: `focus backend --production` on the unmodified project gives `packages/backend/node_modules/app → ../../app` and no link under `packages/app`. The skeleton (28 workspaces, `app` stripped) under `focus --all --production` and the full project unmodified under `focus backend --production` laid out identical store directories (1,061), links (3,836) and link targets. The plan review found this structural: focus adds a workspace to the set only through `tryWorkspaceByDescriptor`, which a `link:` descriptor never matches.
- `YARN_ENABLE_IMMUTABLE_INSTALLS=true` does not guard a focus. A three-workspace project locked with `a → b`, then given an unlocked `a → c` (`workspace:^`): `install --immutable` fails with YN0028 (`+ c: "workspace:^"`), and `workspaces focus a --production` under `YARN_ENABLE_IMMUTABLE_INSTALLS=true` exits 0, links `node_modules/c → ../packages/c`, and leaves `yarn.lock` unchanged (reproduced from the plan review's finding).
- Layout, loading every non-workspace production dependency (104) of the 22 workspaces the closure reaches from each workspace's directory, with `require`:
  - pnpm layout, in place: 97 load. The 7 others (`@backstage/backend-defaults`, `@backstage/plugin-app-backend`, `@backstage/plugin-auth-backend`, `@backstage/plugin-events-backend`, `@backstage/plugin-notifications-backend`, `@backstage/plugin-search-backend-module-pg`, `@backstage-community/plugin-code-coverage-backend`) fail at load, each with "Cannot find module '<its own name>/package.json'". For `@backstage/plugin-app-backend` the require stack ends in `@backstage/backend-plugin-api`'s `dist/paths.cjs.js`, whose `resolvePackagePath` calls `require.resolve(name + "/package.json")` from its own location; the other six's stacks were not read. In a pnpm tree the plugin is not reachable from there; in a hoisted one it is.
  - pnpm layout, copied with `tar` to another directory and the original moved away: the same 97 and the same 7. Every one of its 3,836 links is relative; none absolute.
  - pnpm layout with `node --preserve-symlinks`: 8 load.
  - `node-modules` linker (`focus backend --production`), in place and copied with `tar` with the original moved away: 104 of 104. Its 81 symlinks (28 workspace and `link:` links, 53 `.bin` entries) are all relative.
- The two linkers choose the same packages: 1,056 `name@version` under each, none on one side only. The hoisted tree has 1,086 locators at 1,204 locations: 1,176 package directories and 28 workspace and `link:` links. 301 locations are nested (`node_modules/a/node_modules/b`), 60 locators are at more than one location, and none is under `packages/*/node_modules`.
- Locators map to the install's packages. Each of the 1,176 package locations' locator in `.yarn-state.yml`, with any `virtual:<hash>#` removed, is the locator of some store path in the full install's `locatorByPath`, likewise devirtualized: none unmatched. Patched packages keep their `patch:` locator (`resolve@patch:resolve@npm%3A1.22.12#optional!builtin<compat/resolve>::version=1.22.12&hash=9bd1a5`), so they never map to an unpatched one.
- Files, through that mapping, comparing file set, bytes and the executable bit, and leaving out only Yarn's own nested locations (and the `node_modules/.bin` beside them): 1,170 of the 1,176 locations are identical to the mapped store directory. The 6 others differ only by the executable bit of one file each, 644 in the store and 755 in the hoisted tree: `@grpc/proto-loader`'s `build/bin/proto-loader-gen-types.js` (at two locations), `js-yaml`'s `bin/js-yaml.mjs` (nested under `@backstage/plugin-techdocs-node`), `json5`'s `lib/cli.js`, `marked`'s `bin/marked.js` and `pino-pretty`'s `bin.js`. Each is the target of a `.bin` entry: the `node-modules` linker, after writing a bin link, runs `chmodPromise(target, 493)` (0o755) on its target when it is inside the project (Yarn 4.18.0 bundle). All 53 `.bin` targets in the hoisted tree are 755. Yarn's trees hold only modes 644 and 755 for files (55,466 and 239 in the hoisted tree) and 755 for directories. An earlier comparison with `diff -rq`, which ignores modes, reported all 1,176 identical; the plan review found the 6.
- Virtual instances: across the full install, the 118 `name@version` groups with more than one store directory hold 463 directories, every one identical to its group's first in file set, bytes and executable bit.
- Bazel does not keep those modes: in `e2e/install`'s output tree (Bazel 9.2.0), each of the 580 files of the installed store packages is mode 555, `package.json` included.
- Yarn's records of the hoisted layout agree: `node_modules/.yarn-state.yml` (`__metadata: version: 1, nmMode: classic`) lists 1,204 locations, and the same run's `node_modules/.package-map.json` has the same 1,204 locations as keys (relative to `node_modules`), and no locators. The skeleton's `--all` focus records the same locations but one: it also records `packages/backend/node_modules/app`.
- Yarn 4.18.0's settings for this linker are `nmHoistingLimits`, `nmSelfReferences` and `nmMode` (its configuration schema), and a workspace manifest's `installConfig.hoistingLimits` and `installConfig.selfReferences` (`Manifest.load`). Backstage sets none of them.
- Yarn's focus reported `keytar`, `protobufjs` and `ssh2` as listing build scripts it did not run; `cpu-features` is in the closure too. `better-sqlite3`, the one package the root's `dependenciesMeta` marks `built`, is not. None of the lockfile's 109 entries with `conditions` is in it.
- The fork today, from its sources and tests: links are symlink artifacts with relative targets; `supported_architectures` naming two systems and two CPUs installs all four combinations on a macOS host (`install_fetching_test.sh`, "Named architectures"); `build` is Linux only, and "a Linux host asked for another target platform fails" (README, Native modules); `link:` outside the project and `portal:` are refused before installing (README); the loopback registry answers 404 for any tarball not pinned, and the install fails naming it (`driver.js`).
- rules_img 0.3.28 `image_layer` takes `srcs` as a `string_keyed_label_dict`, `symlinks` as a `string_dict` from path to target, and modes through `default_metadata` and per-path `file_metadata` (`img/private/layer.bzl`).
- The consumer's spike (Oja #4147, 2026-12-10, rules_img 0.3.27, the layer's tar and `mtree` output group read back): a directory artifact given in `srcs` under a key without a trailing slash puts the tree's contents at that path; with a trailing slash it is nested under its own basename. Relative `symlinks` strings are written verbatim (`node_modules/.bin/foo -> ../@scope/foo/lib/index.js`, `node_modules/app -> ../packages/app`), and their targets need not be in the same layer. Source file modes are ignored: every file is 0755 by default, 0644 with `default_metadata = file_metadata(mode = "0644")`, directories 0755; the image will use 0644. Since `srcs` and `symlinks` are attributes, the macro building the layers needs the paths, labels and links when BUILD files load, which a provider cannot give.
- A generated `.bzl` in a module extension's repository, holding `Label("//:store/@scope-pkg-npm-1.0.0+patch-abc")`, loaded by the main module under another apparent name (`use_repo(ext, npm_apparent = "genrepo")`) and passed by a macro to a rule's `string_keyed_label_dict`: the label resolves to the generating repository (`repr` gives `Label("@@gen++ext+genrepo//:store/…")`, `str` the caller's `@npm_apparent//:store/…`), and the rule receives that target's directory artifact. Same on Bazel 9.2.0 and 8.3.0 (`/tmp/labelspike`). A target name of the form `store/<slug>` with `@`, `+` and `.` is accepted; every Backstage store slug is within `[A-Za-z0-9@._-]`.

## Goals / Non-Goals

Goals: give a consumer, per workspace it names, exactly what `yarn workspaces focus <workspace> --production` installs with the `node-modules` linker, at the paths Yarn puts it, as the install's own per-package artifacts with the file modes Yarn gives them and Yarn's relative links; nothing runs.

Non-goals: excluding workspaces' dependencies (below); image layers, ownership or any rules_img wiring (the consumer's); the workspaces' own files and `link:` directories (the consumer places them, as the Dockerfile does today); a production tree in the pnpm layout; running a production tree inside Bazel (`yarn_run` over it, runfiles); platform selection beyond the install's `supported_architectures`.

## Decisions

### Yarn selects the closure, in the install repository

The closure is the output of Yarn's own `yarn workspaces focus <name> --production`, run by the install driver after the install, in a fresh copy of the staged project as it was before the install ran: the root and workspace manifests, the lockfile, patches and the carried settings, with no `node_modules` and no install state. A copy of the installed tree would not do: focus calls `restoreInstallState`, which would hand it the pnpm linker's tree and state. It runs with the install's Yarn cache, loopback registry and settings (`enableNetwork: false`, checksums thrown), `YARN_ENABLE_SCRIPTS=false` and `YARN_NODE_LINKER=node-modules`. The workspace is named to Yarn by its `package.json` `name`; a workspace without one is refused.

The alternative the brief preferred, a rule over a workspace target's provider that filters what the install laid out, is ruled out by the evidence: a subset of the full install is not what Yarn installs (76 extra packages through a dev-satisfied optional peer, different virtual instances), and the selection is global (one edge retargeted 35 links elsewhere). Imitating Yarn's peer resolution in the fork would be a second resolver to keep in step with Yarn's. And the consumer wants one artifact per package with its path, which needs the set at analysis time: an action could only give one tree artifact, which is the grouping the consumer does not want.

The cost: `production` is an attribute of the install, so changing it runs the install repository again, Yarn's full install included. Nothing is downloaded again: the tarballs are their own `yarn_tarball` repositories, pinned by integrity. The focus itself took 3.7 to 8.7 s per run on the backend's closure in the spikes, with a warm cache, as the install's own cache is when the focus follows it. A separate repository per production entry would avoid re-installing, but then its packages would be other artifacts than the install's, extracted and built a second time; reusing the install's is the reason for one repository.

### What keeps the focus to the lockfile

Immutability does not: a focus with an unlocked edge succeeds under `YARN_ENABLE_IMMUTABLE_INSTALLS=true`. What does:

- The focus runs on exactly the manifests and lockfile the install's `yarn install --immutable` accepted a moment before, in the same repository rule. An unlocked edge fails that install with YN0028 before any focus runs; nothing changes a manifest between the two.
- The loopback registry serves only pinned tarballs; a request for any other fails the fetch, naming it.
- Every package location's locator, devirtualized, must be the locator of a package the install laid out, and every link must be to a location, a workspace, or a `link:` directory the install recorded; anything else fails the fetch, naming it.

### Locators, from Yarn's two records

`.yarn-state.yml` is read for each locator's locations, because only it has locators: `.package-map.json` from the same run has the same locations and no locators, and `name@version` conflates a patched package with an unpatched one. The install's locators come from its own install state (`locatorByPath`, already kept for package scripts). Both sides are devirtualized (`virtual:<hash>#` removed) before matching, since a focus re-resolves peers and so has other virtual hashes; any instance of the install's serves, because every instance of a locator holds the same files (463 of 463 directories in 118 groups). An unmatched locator fails the fetch.

`production.js` refuses a `.yarn-state.yml` whose `__metadata.version` is not 1 or whose `nmMode` is not `classic`, and requires its locations to equal the package map's keys: two of Yarn's records disagreeing fails the fetch. The fork supports one Yarn version today (`yarn/private/versions.bzl`), so this check, not a test per version, is what stops a changed format from being misread.

### The production layout is the `node-modules` linker's

The production tree is laid out hoisted, whatever the install uses. Evidence: Backstage's backend does not load from a pnpm tree (7 of 104 dependencies fail, in place and relocated, from `resolvePackagePath`), and `--preserve-symlinks` is worse (8 of 104); hoisted, all 104 load in place and relocated. Hoisting is also what the image uses today, so the image's layout does not change: same packages, same locations, the one `app` link aside. The two linkers choose the same 1,056 packages, so this decides placement, not selection.

Yarn's settings for that linker, `nmHoistingLimits`, `nmSelfReferences` and `nmMode` in `.yarnrc.yml` and `installConfig` in any staged manifest, are refused when `production` is given, naming the setting and the file: the fork does not carry linker settings, and a production tree laid out without them would differ from the project's own without saying so.

Since locations nest, the target declares no artifact at a production path: a store artifact cannot be declared again under `node_modules/a/node_modules/b`, and the consumer places files by path anyway. The paths are provider fields.

### File modes are provider data, from Yarn's tree

Yarn's production tree differs from the install's store only in modes: the `node-modules` linker makes every `.bin` entry's target 755 (6 of 1,176 locations on Backstage). An artifact cannot carry that: Bazel gives every file of the installed packages mode 555, and rules_img ignores source modes anyway. So for each location the provider and `production.bzl` list `executables`, the files Yarn's production tree has at 755, read from disk in the repository rule; every other file is 644 and every directory 755, the only modes Yarn's trees hold. Applying them is the consumer's choice: rules_img's per-path `file_metadata` can set them, and Backstage's image sets 0644 everywhere, since Node.js loads files without the executable bit and its runtime image executes no package file.

The per-location check compares Yarn's production tree with the install's tree for the mapped locator: the same file set and bytes, and the same executable bits except on files a `.bin` entry of the production tree points at, which must be 755. Anything else fails the fetch, naming the package and the file. Only Yarn's own nested locations, and the `node_modules/.bin` beside them, are left out of the comparison, so a `node_modules` directory a package ships (as `resolve`'s tests do) is compared like any other.

### `YarnProductionInfo`, not `YarnNodeModulesInfo`

`YarnNodeModulesInfo.files` and `root` describe a tree laid out in the output directory for Bazel to run from; a production target lays nothing out, and a consumer reading `root` would find the pnpm install, not the production tree. So the target carries a new provider:

- `packages`: a list of structs, one per package location, sorted by path: `path` (under the project root, `node_modules/…`), `label` (the package's target, below), `name`, `version`, `locator`, `files` (the install's directory artifact) and `executables` (paths relative to `path`).
- `links`: dict from a link's path under the project root to its relative target, as Yarn wrote it: links to workspaces and `link:` directories, and `.bin` entries.
- `directories`: the project directories the links point at that the target does not carry, each a workspace in the closure or a `link:` directory. The consumer places their files; a link whose target is neither a location nor one of these is refused when fetching, as is one whose target leaves the project root.
- `architectures`, `yarn_version`, `node_version`: as `YarnNodeModulesInfo` has them.

`DefaultInfo.files` holds the `files` artifacts, so building the target builds those packages and no other. Links are strings because a consumer copying them into an image needs targets, not artifacts, and rules_img's `image_layer` takes symlinks as a `string_dict`.

### The same data at loading time: `production.bzl`

rules_img's `srcs` and `symlinks` are attributes, so the consumer's macro needs the data while its BUILD file loads, before any provider exists. The install repository therefore also writes `production.bzl` at its root, generated from the same `production.json` as the targets:

```starlark
PRODUCTION = {
    "packages/backend": struct(
        packages = [struct(path = "node_modules/express", label = Label("//:store/express-npm-4.21.2-1a2b3c4d5e"), name = "express", version = "4.21.2", locator = "express@npm:4.21.2", executables = []), ...],
        links = {"node_modules/.bin/marked": "../marked/bin/marked.js", ...},
        directories = ["packages/app", "packages/backend", ...],
    ),
}
```

A consumer loads `@npm//:production.bzl` under whatever name it gave the repository. `YarnProductionInfo` stays as designed, for rules and tests; the file is its loading-time view.

Each package's `label` is a new target, one per store package that some production entry holds, named `store/<slug>` after its store directory (`:store/express-npm-4.21.2-1a2b3c4d5e`), whose `DefaultInfo.files` is that package's single directory artifact (the built one for a package named in `build`). No existing target fits: `:node_modules` holds every package, and a direct dependency's target holds everything it reaches. Several locations of one locator share one label. Only packages in a production closure get a target, so an install without `production` generates none (Backstage's backend: 1,057 package locators, 1,056 once devirtualized, so 1,056 targets, against the install's 3,077 store packages).

The labels are written as `Label("//:store/<slug>")`, with no repository name. `Label()` in a `.bzl` resolves a repository-relative string against the repository the file is in, so the label names the install repository whatever apparent name the consumer loads it under, and nothing in the file depends on the canonical name Bazel gives the repository; no `@@` literal is written, which buildifier's lint refuses in the fork. Shown on Bazel 9.2.0 and 8.3.0 (Evidence).

The file is deterministic: sorted keys and lists, labels without repository names, no absolute path, so its bytes are the same in two output bases, and on two hosts given the same inputs and the same named architectures. With `supported_architectures` left to the host's (`current`), the closure itself can differ by host, and the file with it. A test compares its bytes across two output bases, and a test rule in the integration consumer holds it equal to `YarnProductionInfo` for each target: the same paths, labels (as the targets owning each location's `files`), names, versions, locators, executables, links and directories.

### No exclusion

`production` is a list of workspace directories: `production = ["packages/backend"]`, giving `:packages/backend/production` (`.` gives `:production`). An earlier draft let an entry exclude workspaces' dependencies by stripping their manifests before the focus, as Backstage's skeleton strips a bundled package. It is dropped: Backstage does not need it, since the backend reaches `app` only through `link:`, which never adds a workspace to the focus; stripping manifests made the focus's project differ from the one the install checked, which is what keeps it to the lockfile; and its ground truth would have stripped manifests the same way, proving nothing about the definition. A future `workspace:` edge from the backend to `app` would bring `app`'s dependencies; the consumer's own test, which holds the target equal to Backstage's skeleton, would catch it. Exclusion returns as its own change when a consumer needs it.

Focusing one workspace, not the skeleton's `--all` over a reduced project: Yarn's own command for "this workspace's production closure", and on Backstage the same packages at the same locations but one link (`packages/backend/node_modules/app` in the skeleton's `--all`, `node_modules/app` otherwise). The root's `devDependencies` are not in a workspace's closure; `.` focuses the root itself.

### No lifecycle scripts; built packages are the built ones

The focus runs with scripts disabled, as the install does. A package named in `build` is, in a production target, the install's built artifact: the same artifact every other target holds, built with Bazel's toolchains on Linux. The per-location check compares Yarn's unbuilt trees, so the built output is what it adds. Since `build` is Linux only and builds for the host, a production target holding a built package exists only on a Linux host building for itself.

### Architectures are the install's

The focus runs with the install's `supportedArchitectures`: a per-platform package for a platform the install does not name is not in the target. Today a macOS host can install for Linux x86-64 by naming it (with its own system and CPU if the same install serves local work), and a production target then holds both platforms' packages wherever the lockfile has per-platform packages. The backend's closure has none of the lockfile's 109 conditional entries, so for this consumer it does not matter yet.

### Ground truth from a separate Yarn run

The tests' expectation is not the fork's output: an integration test runs the pinned Yarn bundle itself (`tests/install/yarn_bundles.bzl`), in a fresh copy of the fixture project, with the fixture registry, `nodeLinker: node-modules`, `YARN_ENABLE_SCRIPTS=false` and `yarn workspaces focus <name> --production`. It then walks the tree on disk: each directory holding a `package.json` under a `node_modules` directory, reached without following symlinks, is a location with its `name@version`; each symlink a link with its `readlink`; each file's mode recorded. The production target's provider, dumped by a test rule, must give exactly those locations and links; each location's artifact must hold the files on disk there (bytes), leaving out only the locations nested in it and their `.bin`; and its `executables` must be exactly the files at 755 there. It reads neither `.yarn-state.yml` nor the package map nor the install state, which are what the fork reads.

## Risks / Trade-offs

Risks:

- `.yarn-state.yml` and the install state are Yarn's internal records, not APIs. A changed format is refused by the metadata and agreement checks rather than misread; a change they do not see is caught by the ground-truth comparison when a Yarn version is added.
- A native package built in the install's pnpm layout and used at a hoisted location: a build that records a path to a dependency at build time would point at a store path that is not in the image. The test loads a built package from a relocated production tree on Linux.
- Modes are data the consumer must apply. A consumer that copies artifacts and ignores `executables` gets whatever its packer gives (Bazel's 555, rules_img's 0755 default): every file executable, which runs, but is not Yarn's tree.
- `production.bzl` and `YarnProductionInfo` are two views of one `production.json`; a consumer reading one and a rule reading the other could drift if the generation of either changed alone. The equality test guards that.

Known limits:

- The production tree is hoisted only. A project whose production code needs the pnpm layout's strictness gets the hoisted one.
- A project that sets any `node-modules` linker setting cannot have a production target.
- No workspace's dependencies can be excluded.
- Changing `production` runs the whole install again, without downloading.
- A production target holds every architecture the install names.
- A package at several locations is one artifact placed several times: the image holds its files once per location, as the Dockerfile's does (60 such packages on Backstage).
- Workspaces' files and `link:` directories are not in the target; `directories` names them. The consumer places its own `package.json` files; the Dockerfile placed the skeleton's packed ones.

## Open Questions

- Should a production entry be able to narrow the install's `supported_architectures` (a subset, refused otherwise), so a macOS developer's install that names both platforms still gives a Linux-only production target? Not needed by the backend's closure today.
- The brief asked for `YarnNodeModulesInfo` on the target; this design gives `YarnProductionInfo` instead, for the reason above.
- Whether rules_img's `file_metadata` can set the mode of a file inside a directory artifact given in `srcs` was not run; the consumer does not need it today.
