## Why

Oja's Backstage bundle actions and its Jest test actions run on Linux x86-64 remote executors, and each takes a `node_modules.tar` built on the host by a plain `yarn install` with the `node-modules` linker. That tarball is host-built, so it is neither checked against the pinned tarballs nor the same on every host, and it is rebuilt outside Bazel's cache. The install's own targets are the wrong shape for these actions: `@npm//:node_modules` is the pnpm layout, strict, where Backstage loads packages its manifests do not declare, and it keeps one copy of a package per peer set, which webpack would bundle twice. The production closure (`production`) is hoisted, but holds one workspace's production dependencies, not the whole project with its dev dependencies, and is per-package artifacts, not one input.

## What Changes

- `yarn.install` gains `hoisted`, a boolean, false by default. When true, the install repository runs the pinned Yarn's `yarn install --immutable --mode=skip-build` of the whole project, dev dependencies included, offline, with lifecycle scripts disabled and the `node-modules` linker, on a fresh copy of the project as staged, with the install's settings, cache and loopback registry, and gives the result as `:hoisted`.
- `:hoisted` is one directory artifact (`ctx.actions.declare_directory`), assembled by one action from the install's own package artifacts: each package location's files copied to Yarn's path (the built ones for a package named in `build`), and each link Yarn wrote among the package locations (`.bin` entries, links between locations) created with Yarn's relative target, every file 0755 so that the tree's digest does not depend on where it is assembled. Links into workspaces and `link:` directories are not in the tree; they are data, for the consumer to create where it stages the project.
- A new provider, `YarnHoistedInfo`: `tree` (the directory `File`), `links` and `directories` (links into the project and the directories they lead into), `built` (locations holding built packages), `executables` (files Yarn's tree has executable, as data), `listing` (a walk of the assembled tree, for comparing trees across hosts), and `architectures`, `yarn_version`, `node_version`.
- The derivation is `production.js`'s, generalised: `deriveTree` takes the tree's kind, `production` or `hoisted`, and maps each location to the install's store artifact by devirtualized locator, compared byte for byte. A hoisted tree allows a package named in `build`, as the install's build of its one store directory, and refuses it only when the install has more than one instance of it.
- Fetching fails, naming the cause, before any Yarn run: when `supported_architectures` does not name exactly one `os`, one `cpu` and one `libc`, none of them `current`; when `.yarnrc.yml` sets `nmHoistingLimits`, `nmSelfReferences` or `nmMode`, or a manifest sets `installConfig` (the checks `production` makes, factored out); when a workspace declares `bin`. After the Yarn run: when it asked the registry for anything the install did not fetch; when a location's files differ from the install's other than by a `.bin` target's execute bit, a package shipping files in its own root `node_modules` included; when a built package has several instances.
- Without `hoisted`, nothing about the install changes: no extra Yarn run, no new targets, no new file in the repository.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `yarn-dependencies`: a new requirement, "Hoisted tree".

## Impact

- `yarn/private/extensions.bzl`, `repository.bzl`: the `hoisted` attribute; `:hoisted` and its store targets in the generated `BUILD` file.
- `driver.js`: the hoisted Yarn run after the production focuses; `hoisted.json`. `production.js`: `deriveTree`, `deriveHoisted`, `hoistedRefusals`, and `architectureRefusals` and `linkerRefusals` shared with `productionRefusals`.
- `node_modules.bzl`: `yarn_hoisted`; `yarn/private/install/hoisted.js`, the assembler; `yarn/providers.bzl`: `YarnHoistedInfo`.
- Tests: `tests/install/hoisted_test.js`; `tests/integration/hoisted_test.sh` in `integration_tests`.
- README and the `yarn.install` attribute docs. The consumer's Backstage and Jest actions are Oja's, not this change's.
