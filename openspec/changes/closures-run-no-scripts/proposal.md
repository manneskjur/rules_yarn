## Why

A production closure is laid out with lifecycle scripts disabled, but two kinds ran as it was fetched. `enableScripts: false` stops neither a workspace's own `preinstall`, `install` and `postinstall` nor a package's that `dependenciesMeta.<name>.built: true` names in the root's manifest, and `yarn workspaces focus` has no `--mode=skip-build` (Yarn 4.18.0, `Project.linkEverything`, `jsInstallUtils.extractBuildRequest`). A `postinstall` that needs a file of the project failed the install, since only the manifests are there, and one that wrote into `node_modules` was refused as a file Yarn does not write. It also ran a script of the project during a fetch.

## What Changes

- The copy of the project that each closure is focused in has those scripts taken out of its manifests, as `yarn_production_archive` already does; both use one function.

## Impact

`yarn/private/install/scripts.js` (new), `driver.js`, `offline_production.js` and `.bzl`, `repository.bzl` (which watches the driver's modules), and `BUILD.bazel`, whose pin program holds the module. Cases in `tests/integration/production_test.sh`. A project without such scripts has the same closure as before. No API changes.
