## Why

A deployment needs a workspace's production dependencies as a file for one platform, often not the one that builds it, and for more than one manifest. A production closure (`production-closure`) is made as the install is fetched, for every architecture the install names together, and is data for a rule that places packages itself.

## What Changes

- `yarn.install` gains `production_cache`, which gives `:production_inputs`: the project's manifests, lockfile, patches and plugins, and Yarn's cache of every fetched package.
- A public rule, `yarn_production_archive`, runs `yarn workspaces focus` over them in an action, without network or lifecycle scripts, and archives the `node_modules` directories Yarn writes.
- The archive is for the target platform. `libc` is an attribute, since `@platforms` has no constraint for it.

## Impact

- `yarn/private/install/`: `offline_production.bzl`, `offline_production.js`, `plugin.cjs`, `driver.js`, `production.js`, `repository.bzl`; `yarn/defs.bzl`; `yarn/private/extensions.bzl`.
- Tests: `tests/install/offline_production_test.js`, `tests/integration/production_archive_test.sh` on both Bazel versions, `e2e/install`.
- README: "Offline production archives", the attribute tables.
