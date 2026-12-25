## Why

A consumer's bundle and Jest test actions run on Linux x86-64 remote executors, and each takes a `node_modules.tar` built on the host by a plain `yarn install` with the `node-modules` linker. That tarball is host-built, so it is neither checked against the pinned tarballs nor the same on every host, and it is rebuilt outside Bazel's cache. The install's own targets are the wrong shape for these actions: `@npm//:node_modules` is the pnpm layout, strict, where Backstage, which the project is built on, loads packages its manifests do not declare, and it keeps one copy of a package per peer set, which webpack would bundle twice. The production closure (`production`) is hoisted, but holds one workspace's production dependencies, not the whole project with its dev dependencies.

## What Changes

- `yarn.install` gains `hoisted`, a boolean, false by default. When true, the install repository runs the pinned Yarn's `yarn install --immutable --mode=skip-build` of the whole project, dev dependencies included, offline, with lifecycle scripts disabled and the `node-modules` linker, on a fresh copy of the project as staged, with the install's settings, cache and loopback registry, and gives the result as `:hoisted`.
- `:hoisted` is data over the install's own package artifacts, not a copy of them: each install path under the project root where Yarn puts a package maps to that package's existing directory artifact (the store target production closures use), compared byte for byte with Yarn's tree at fetch; the `.bin` entries and the links into workspaces and `link:` directories are given with Yarn's relative targets, for the consumer to create where it stages the project. No action copies a package, so a remote executor's limit on one action's output files does not bound the project's size, and a lockfile change touches only the packages it changes.
- A new provider, `YarnHoistedInfo`: `packages` (install path to directory `File`), `bins`, `links`, `directories`, `files` (the artifacts, also `DefaultInfo`), `executables` (Yarn's execute bits) and `made_executable` (those Yarn set that the package does not have), `listing` (a file naming each location's store target and content digest, for comparing hosts), and `architectures`, `yarn_version`, `node_version`.
- The derivation is `production.js`'s, generalised: `deriveTree` takes the layout's kind, `production` or `hoisted`, and maps each location to the install's store artifact by devirtualized locator, compared byte for byte.
- Fetching fails, naming the cause, before any Yarn run: when `build` is given; when `supported_architectures` does not name exactly one `os`, one `cpu` and one `libc`, none of them `current`; when `.yarnrc.yml` sets `nmHoistingLimits`, `nmSelfReferences` or `nmMode`, or a manifest sets `installConfig` (the checks `production` makes, factored out); when a workspace declares `bin`. After the Yarn run: when it asked the registry for anything the install did not fetch; when a location's files differ from the install's other than by a `.bin` target's execute bit, a package shipping files in its own root `node_modules` included; when Yarn writes a link into a package location that is not a `.bin` entry.
- Without `hoisted`, nothing about the install changes: no extra Yarn run, no new targets, no new file in the repository.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `yarn-dependencies`: a new requirement, "Hoisted layout".

## Impact

- `yarn/private/extensions.bzl`, `repository.bzl`: the `hoisted` attribute; `:hoisted` and its store targets in the generated `BUILD` file, and the listing file.
- `driver.js`: the hoisted Yarn run after the production focuses; `hoisted.json`. `production.js`: `deriveTree`, `deriveHoisted`, `hoistedRefusals`, `contentDigest`, `hoistedListing`, and `architectureRefusals` and `linkerRefusals` shared with `productionRefusals`.
- `node_modules.bzl`: `yarn_hoisted`, which runs no action; `yarn/providers.bzl`: `YarnHoistedInfo`.
- Tests: `tests/install/hoisted_test.js`; `tests/integration/hoisted_test.sh` in `integration_tests`.
- README and the `yarn.install` attribute docs. The consumer's bundle and Jest actions, and how they stage the layout, are its own, not this change's.
