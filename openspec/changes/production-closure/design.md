## Context

An install lays out every dependency of the project with Yarn's pnpm linker, each store package a directory artifact and each link a symlink artifact with Yarn's relative target (`ctx.actions.declare_symlink` and `ctx.actions.symlink(target_path = …)`, `node_modules.bzl`). Its targets serve Bazel's own work: tests, builds and package scripts.

The consumer this change is for is Oja's Backstage image. Its Dockerfile (`app/infra/backstage/Dockerfile`, stages `deps-prod` and `deps-tree`) copies the skeleton `backstage-cli` writes for the backend, runs `YARN_ENABLE_SCRIPTS=false yarn workspaces focus --all --production` over it with the project's `nodeLinker: node-modules`, and copies `node_modules/` and `packages/*/node_modules` to `/app`. The skeleton is the root `package.json`, `yarn.lock` and the packed manifest of every workspace the backend reaches through `dependencies` and `optionalDependencies` (`resolveLocalDependencies` and `PackageGraph`, `@backstage/cli-node`), stopping at a `bundled` package, whose manifest has those fields and `devDependencies` and `peerDependencies` deleted (`createDistWorkspace.cjs.js`, `@backstage/cli-module-build`). The image is built with rules_img 0.3.28 on Linux x86-64. The consumer wants each package as an artifact with its install path, and decides layers itself.

## Evidence

All runs 2026-12-10, macOS arm64, Node.js 24.21.0 (the rules_nodejs toolchain's), Yarn 4.18.0 (`yarn-4.18.0.cjs`, SHA-256 `fb8b1d20…`), on a copy of the Backstage project's `package.json`, `yarn.lock` (31,488 lines, 2,785 entries) and its 46 workspaces' manifests only, `YARN_ENABLE_SCRIPTS=0`. Scripts in `/tmp/prodspike/tools` (not committed).

- Full install, pnpm linker, `install --immutable --mode=skip-build`: 3,077 store directories. `focus backend --production`, pnpm linker: 1,061 store directories, 3,836 links, `yarn.lock` unchanged, 8.3 s with a warm global cache.
- The production closure computed from the full install's `node_modules/.package-map.json` (the backend's and each reached workspace's `dependencies` and `optionalDependencies`, then every store package's edges) is not Yarn's: 1,121 store directories, 76 of them absent from the real focus and 16 of the real focus's absent from it. The first difference traced: `@backstage/plugin-catalog-node` 2.2.6 has an optional peer `@backstage/backend-test-utils`, which `packages/signoz-backend` satisfies from its `devDependencies`; the full install's virtual instance links it, and through it `@types/jest`, `expect` and Jest's tree. The real focus has no dev dependency to satisfy it, so its virtual instances (`@backstage-backend-defaults-virtual-94baedcf8d` against the full install's `…-8cf11fca0a`, and others) have other hashes.
- Production selection is global, not per workspace: changing the backend's `app` dependency from `link:../app` to `workspace:^` brought 2,633 store directories and retargeted 35 links of packages both trees share (virtual instances resolved anew).
- `link:` does not carry the target's dependencies: `focus backend --production` on the unmodified project gives `packages/backend/node_modules/app → ../../app` and no link under `packages/app`. So, on this project, focusing the backend alone already gives the skeleton's set:
  - the skeleton (28 workspaces, `app` stripped) under `focus --all --production`, the full project with `app` stripped under `focus backend --production`, and the full project unmodified under `focus backend --production` laid out identical store directories (1,061), links (3,836) and link targets;
  - with the `workspace:^` edge, stripping `app`'s dependency fields gave the same 1,061 and 3,836 again, so removing the fields is what excludes a workspace reached by `workspace:`;
  - with `YARN_ENABLE_IMMUTABLE_INSTALLS=true` and `app` stripped, the focus passes: removing dependencies does not make Yarn want to change the lockfile.
- Layout, loading every non-workspace production dependency (104) of the 22 workspaces the closure reaches from each workspace's directory, with `require`:
  - pnpm layout, in place: 97 load. The 7 others (`@backstage/backend-defaults`, `@backstage/plugin-app-backend`, `@backstage/plugin-auth-backend`, `@backstage/plugin-events-backend`, `@backstage/plugin-notifications-backend`, `@backstage/plugin-search-backend-module-pg`, `@backstage-community/plugin-code-coverage-backend`) fail at load, each with "Cannot find module '<its own name>/package.json'". For `@backstage/plugin-app-backend` the require stack ends in `@backstage/backend-plugin-api`'s `dist/paths.cjs.js`, whose `resolvePackagePath` calls `require.resolve(name + "/package.json")` from its own location; the other six's stacks were not read. In a pnpm tree the plugin is not reachable from there; in a hoisted one it is.
  - pnpm layout, copied with `tar` to another directory and the original moved away: the same 97 and the same 7. Every one of its 3,836 links is relative; none absolute.
  - pnpm layout with `node --preserve-symlinks`: 8 load.
  - `node-modules` linker (`focus backend --production`, `app` stripped), in place and copied with `tar` with the original moved away: 104 of 104. Its 81 symlinks (28 workspace and `link:` links, 53 `.bin` entries) are all relative.
- The two linkers choose the same packages: 1,056 `name@version` under each, none on one side only. The hoisted tree has 1,086 locators at 1,204 locations, 301 of them nested (`node_modules/a/node_modules/b`), 60 locators at more than one location, and none under `packages/*/node_modules`.
- The hoisted tree's package directories are the pnpm store's: each of its 1,176 package locations, nested `node_modules` excluded, is identical (`diff -rq --no-dereference`) to the pnpm store directory of the same `name@version`. Virtual instances of one `name@version` hold identical files: 118 of 118 groups with more than one instance in the full install.
- Yarn's record of the hoisted layout is `node_modules/.yarn-state.yml` (`__metadata.nmMode: classic`), each locator with its `locations`. The skeleton's `--all` focus and the single-workspace focus record the same locations but one: the skeleton also records `packages/backend/node_modules/app`.
- Yarn's focus reported `keytar`, `protobufjs` and `ssh2` as listing build scripts it did not run; `cpu-features` is in the closure too. `better-sqlite3`, the one package the root's `dependenciesMeta` marks `built`, is not. None of the lockfile's 109 entries with `conditions` is in it.
- The fork today, from its sources and tests: links are symlink artifacts with relative targets; `supported_architectures` naming two systems and two CPUs installs all four combinations on a macOS host (`install_fetching_test.sh`, "Named architectures"); `build` is Linux only, and "a Linux host asked for another target platform fails" (README, Native modules).
- rules_img 0.3.28 `image_layer` takes `srcs` as a `string_keyed_label_dict` and `symlinks` as a `string_dict` from path to target (`img/private/layer.bzl`); how its layer tool reads a symlink or directory artifact was not run.

## Goals / Non-Goals

Goals: give a consumer, per workspace it names, exactly the packages `yarn workspaces focus <workspace> --production` installs, at the paths Yarn puts them, as the install's own per-package artifacts and Yarn's relative links, with a way to exclude named workspaces' dependencies; nothing runs.

Non-goals: image layers, ownership, modes or any rules_img wiring (the consumer's); the workspaces' own files (the consumer places them, as the Dockerfile does today); a production tree in the pnpm layout; running a production tree inside Bazel (`yarn_run` over it, runfiles); platform selection beyond the install's `supported_architectures`.

## Decisions

### Yarn selects the closure, in the install repository

The closure is the output of Yarn's own `yarn workspaces focus <name> --production`, run by the install driver after the install, in a separate copy of the staged project, with the install's Yarn cache, loopback registry and settings (`enableNetwork: false`, immutable, checksums thrown), `YARN_ENABLE_SCRIPTS=false` and `YARN_NODE_LINKER=node-modules`. The workspace is named to Yarn by its `package.json` `name`; a workspace without one is refused.

The alternative the brief preferred, a rule over a workspace target's provider that filters what the install laid out, is ruled out by the evidence: a subset of the full install is not what Yarn installs (76 extra packages through a dev-satisfied optional peer, different virtual instances), and the selection is global (one edge retargeted 35 links elsewhere). Imitating Yarn's peer resolution in the fork would be a second resolver to keep in step with Yarn's. And the consumer wants one artifact per package with its path, which needs the set at analysis time: an action could only give one tree artifact, which is the grouping the consumer does not want.

The cost: `production` is an attribute of the install, so changing it runs the install repository again, Yarn's full install included. Nothing is downloaded again: the tarballs are their own `yarn_tarball` repositories, pinned by integrity. The focus itself took 3.7 to 8.7 s per run on the backend's closure in the spikes, with a warm cache, as the install's own cache is when the focus follows it. A separate repository per production entry would avoid re-installing, but then its packages would be other artifacts than the install's, extracted and built a second time; reusing the install's is the reason for one repository.

### Exclusion is in the install's attribute, by removing the excluded workspace's dependency fields

`production = {"packages/backend": ["packages/app"]}`. Before the focus, each excluded workspace's staged `package.json` loses `dependencies`, `devDependencies`, `peerDependencies` and `optionalDependencies`, as Backstage's skeleton strips a bundled package. It is still a workspace, so links to it are written and its directory is listed in the provider for the consumer's files; a package it alone would have brought is absent, one another path reaches is present. The repository rule stays generic: the attribute names directories, and nothing in it knows Backstage. On the Backstage project the backend reaches `app` only through `link:`, which brings no dependencies, so `exclude` is not needed there (the unstripped focus equals the skeleton's); it is needed for a `workspace:` edge, where it was shown to restore the same set.

Focusing one workspace, not the skeleton's `--all` over a reduced project: Yarn's own command for "this workspace's production closure", and on Backstage the same packages at the same locations but one link (`packages/backend/node_modules/app` in the skeleton's `--all`, `node_modules/app` otherwise). The root's `devDependencies` are not in a workspace's closure; `.` focuses the root itself.

### The production layout is the `node-modules` linker's

The production tree is laid out hoisted, whatever the install uses. Evidence: Backstage's backend does not load from a pnpm tree (7 of 104 dependencies fail, in place and relocated, from `resolvePackagePath`), and `--preserve-symlinks` is worse (8 of 104); hoisted, all 104 load in place and relocated. Hoisting is also what the image uses today, so the image's layout does not change: same packages, same locations, the one `app` link aside. The two linkers choose the same 1,056 packages, so this decides placement, not selection.

Yarn's record of it, `node_modules/.yarn-state.yml`, gives each locator's locations; the links (workspace, `link:` and `.bin`) are read from disk with `readlink`. A location's files are the install's artifact for that package: the hoisted directories equal the pnpm store's for the same `name@version` (1,176 of 1,176), and every virtual instance of a package holds the same files, so any of the install's instances serves. The driver checks that equality per location against the install's recorded layout and fails, naming the package, if it does not hold. A production locator the install did not lay out fails the same way.

Since locations nest, the target declares no artifact at a production path: a store artifact cannot be declared again under `node_modules/a/node_modules/b`, and the consumer places files by path anyway. The paths are provider fields.

### `YarnProductionInfo`, not `YarnNodeModulesInfo`

`YarnNodeModulesInfo.files` and `root` describe a tree laid out in the output directory for Bazel to run from; a production target lays nothing out, and a consumer reading `root` would find the pnpm install, not the production tree. So the target carries a new provider:

- `packages`: a list of structs, one per location, sorted by path: `path` (under the project root, `node_modules/…`), `name`, `version`, `files` (the install's directory artifact).
- `links`: dict from a link's path under the project root to its relative target, as Yarn wrote it.
- `workspaces`: the directories of the workspaces in the closure, the focused one included; `excluded`: those excluded.
- `architectures`, `yarn_version`, `node_version`: as `YarnNodeModulesInfo` has them.

`DefaultInfo.files` holds the `files` artifacts, so building the target builds those packages and no other. Links are strings because a consumer copying them into an image needs targets, not artifacts, and rules_img's `image_layer` takes symlinks as a `string_dict`.

### No lifecycle scripts; built packages are the built ones

The focus runs with scripts disabled, as the install does. A package named in `build` is, in a production target, the install's built artifact: the same artifact every other target holds, built with Bazel's toolchains on Linux. Its files are compared with Yarn's layout before building, so the built output is what it gains. Since `build` is Linux only and builds for the host, a production target holding a built package exists only on a Linux host building for itself.

### Architectures are the install's

The focus runs with the install's `supportedArchitectures`. Today a macOS host can install for Linux x86-64 by naming it (with its own system and CPU if the same install serves local work), and a production target then holds both platforms' packages wherever the lockfile has per-platform packages. The backend's closure has none of the lockfile's 109 conditional entries, so for this consumer it does not matter yet.

### Ground truth from a separate Yarn run

The tests' expectation is not the fork's output: an integration test runs the pinned Yarn bundle itself (`tests/install/yarn_bundles.bzl`), in a fresh copy of the fixture project, with the fixture registry, `nodeLinker: node-modules`, `YARN_ENABLE_SCRIPTS=false` and `yarn workspaces focus <name> --production`, the excluded workspaces' dependency fields removed by the test's own code. It then walks the tree on disk: each directory holding a `package.json` under any `node_modules` is a location with its `name@version`, each symlink a link with its `readlink`. The production target's provider, dumped by a test rule, must give exactly those locations and links, and each location's artifact must hold the files on disk there, nested `node_modules` aside. It reads neither `.yarn-state.yml` nor the package map, which are what the fork reads.

## Risks / Trade-offs

Risks:

- `.yarn-state.yml` is Yarn's internal record, not an API. A Yarn version that changes it breaks the layout derivation; the tests run on every version in `yarn/private/versions.bzl`, and the ground-truth comparison catches a silent change.
- A native package built in the install's pnpm layout and used at a hoisted location: a build that records a path to a dependency at build time would point at a store path that is not in the image. The test loads a built package from a relocated production tree on Linux.
- The ground truth strips excluded workspaces' fields the same way the fork does; it checks Yarn's selection over that project, not the definition of exclusion. The definition is fixed by the spec and matches Backstage's skeleton, which the evidence shows gives the same tree.

Known limits:

- The production tree is hoisted only. A project whose production code needs the pnpm layout's strictness gets the hoisted one.
- Yarn's `nm*` settings (`nmHoistingLimits`, `nmSelfReferences`, `nmMode`) are not carried, as no linker setting is: the tree is what Yarn's defaults hoist. A project that sets them gets another layout than its own Yarn would give.
- Changing `production` runs the whole install again, without downloading.
- A production target holds every architecture the install names.
- A package at several locations is one artifact placed several times: the image holds its files once per location, as the Dockerfile's does (60 such packages on Backstage).
- Workspaces' files, including the excluded ones' manifests, are not in the target. The consumer places its own `package.json` files; the Dockerfile placed the skeleton's packed ones.

## Open Questions

- Should a production entry be able to narrow the install's `supported_architectures` (a subset, refused otherwise), so a macOS developer's install that names both platforms still gives a Linux-only production target? Not needed by the backend's closure today.
- Should `nmHoistingLimits` and `nmSelfReferences` be carried for production runs? Backstage sets neither.
- The brief asked for `YarnNodeModulesInfo` on the target; this design gives `YarnProductionInfo` instead, for the reason above. If a consumer needs both, `YarnNodeModulesInfo` would have to describe a tree that is not laid out.
- How rules_img 0.3.28's layer tool reads a directory artifact given in `srcs` was not run; if it needs a label per package, the consumer writes a rule over the provider. A spike on Linux x86-64 in Oja would settle it.
