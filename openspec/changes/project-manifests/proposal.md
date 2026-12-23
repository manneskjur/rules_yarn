## Why

Each workspace's `package.json` was an input of the install whole, and of every offline production archive. So an edit that cannot change what is installed, to `scripts`, `exports` or `sideEffects`, installed the project again and built every archive again.

## What Changes

- An install that loads no Yarn plugin of the project reads each `package.json` through a projection holding only the fields Yarn resolves, links and lays a project out by. An edit of any other field installs nothing.
- The offline production archives read the same projection, of the project's manifests and of those given through `manifests`. A manifest given there that differs in another field is no longer refused.
- `yarn_run` and `yarn_run_test` keep the whole file, and take script names from the checkout, so a new script needs no install where the manifests are projected.
- An install that loads Yarn plugins of the project reads each `package.json` whole, as before, unless the consumer sets `project_manifests`. `manifest_fields` then names further fields to keep, for the plugins that read them.

## Impact

`yarn/private/extensions.bzl`; in `yarn/private/install/`, new `project_repository.bzl` and `project.js`, and `repository.bzl`, `stage.bzl`, `driver.js`, `plugin.cjs`, `pin_repository.bzl`, `pin.cjs` and `offline_production.bzl`; tests, `e2e/install`, README. Each install has one more repository, `<name>___project`, which consumers do not name.

A project whose Yarn plugins are loaded gains nothing until it sets `project_manifests`, and must then name every further field they read: a plugin finds any other missing.
