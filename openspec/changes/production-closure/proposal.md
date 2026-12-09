## Why

A Node.js service's container image holds its production dependencies, not the project's whole install. Oja's Backstage image is the first consumer: its Dockerfile asks Backstage's CLI for a "skeleton" (the backend's workspace closure as packed manifests, with the bundled frontend's dependencies stripped), runs `yarn workspaces focus --all --production` over it with scripts disabled and `nodeLinker: node-modules`, and copies the resulting `node_modules` trees to `/app`. Moving that image to rules_img means Bazel has to produce the same set of packages, at the same install paths, as per-package artifacts. An install has nothing like it: `:node_modules` and the workspace targets hold every dependency the project's own work needs, dev dependencies included, laid out with the pnpm linker.

Two facts, from runs on the Backstage project (design.md, Evidence), rule out deriving it from what an install already has. Yarn's production selection is not a subset of the full install: peers resolve differently once dev dependencies are absent (an optional peer satisfied by a workspace's dev dependency pulls `@backstage/backend-test-utils` and Jest into a subset of the full tree, 76 packages a real `focus --production` does not install). And the pnpm layout does not run the Backstage backend: 7 of the backend's 104 non-workspace production dependencies fail to load, in place and after relocation, because Backstage's `resolvePackagePath` resolves a plugin's `package.json` from `@backstage/backend-plugin-api`'s location, which only a hoisted tree satisfies.

## What Changes

- `yarn.install` gains `production`, a list of workspace directories (`.` for the root). For each, the install repository runs Yarn's own `yarn workspaces focus <workspace> --production`, offline, with scripts disabled and the `node-modules` linker, on a fresh copy of the project the install checked against the lockfile, with the same pinned tarballs, and gives the result as a target, `:<workspace>/production` (`:production` for the root).
- The target carries a new provider, `YarnProductionInfo`: one entry per package location Yarn chose (its path under the project, such as `node_modules/express` or `node_modules/a/node_modules/b`, its name, version and locator, the install's own artifact for that package, and the files Yarn makes executable there), every link Yarn wrote (workspace and `link:` links, `.bin` entries) as a path and its relative target, and the project directories those links point at, which the consumer supplies. Files are the install's existing per-package artifacts, built packages included; nothing is grouped into layers.
- No lifecycle script runs. A package named in `build` is the built one, as in every other target.
- The fetch fails, naming what it found: a production entry that is not a workspace or has no name; a `node-modules` linker setting in `.yarnrc.yml` or a manifest's `installConfig`; a location whose locator the install did not lay out, or whose files differ from the install's other than by the executable bit Yarn gives `.bin` targets; a link that leaves the project or points at nothing the target or its directories account for; a Yarn record of an unknown format, or two of Yarn's records that disagree.
- Excluding workspaces' dependencies is out of scope until a consumer needs it: Backstage's backend reaches its frontend only through `link:`, which brings no dependencies.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `yarn-dependencies`: a new requirement, "Production closures".

## Impact

- `yarn/private/extensions.bzl` and `repository.bzl`: the `production` attribute; the production targets in the generated `BUILD` file.
- `driver.js`: a production run per entry after the install, on a fresh copy of the staged project, reusing the install's Yarn cache and loopback registry; the linker-setting refusals; a new `production.js` reading Yarn's `node_modules/.yarn-state.yml`, its package map, the links and modes on disk, and the install state's locators.
- `node_modules.bzl`: a `yarn_production` rule mapping locations to the install's per-package artifacts; `yarn/providers.bzl`: `YarnProductionInfo`.
- Integration tests compare each production target with a separate run of the pinned Yarn on the same fixture; `e2e/install` gains a production target.
- README, the API docs, the scenarios and the wiki. Oja's Dockerfile and its rules_img wiring are Oja's, not this change's.
