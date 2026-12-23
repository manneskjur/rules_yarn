## Why

Each workspace's `package.json` was an input of the install whole, and of every offline production archive. So an edit that cannot change what is installed, to `scripts`, `exports` or `sideEffects`, installed the project again and built every archive again.

## What Changes

- An install reads each `package.json` through a projection holding only the fields Yarn resolves, links and lays a project out by. An edit of any other field installs nothing.
- The offline production archives read the same projection, of the project's manifests and of those given through `manifests`. A manifest given there that differs in another field is no longer refused.
- `yarn_run` and `yarn_run_test` keep the whole file, and take script names from the checkout, so a new script needs no install.
- `yarn.install` gains `manifest_fields`: further fields, for a project whose Yarn plugins read them.

## Impact

`yarn/private/extensions.bzl`; in `yarn/private/install/`, new `project_repository.bzl` and `project.js`, and `repository.bzl`, `stage.bzl`, `driver.js`, `plugin.cjs`, `pin_repository.bzl`, `pin.cjs` and `offline_production.bzl`; tests, `e2e/install`, README. Each install has one more repository, `<name>___project`, which consumers do not name.

A project whose Yarn plugin reads another field of a `package.json` must name it in `manifest_fields`: the plugin finds it missing otherwise.
