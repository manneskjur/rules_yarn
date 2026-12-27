## Why

An install takes the packages of the platforms `supported_architectures` names, and without it those of the host, as Yarn does. Nothing compared that with the platform a target is built for. A build for Linux on a Mac, with `supported_architectures` forgotten, gave a tree holding the Mac's `esbuild` and, for Linux, a directory with only a `package.json`. It built, and failed where the program ran, or was shipped.

## What Changes

- A target fails when it is built if it holds a package Yarn left out that its target platform would have used. The message names the package, the platform and `supported_architectures`.
- The other targets of the install build, those of its other dependencies included.
- The default stays Yarn's own, the host.

**BREAKING** for a build for another platform that names none: a `yarn_run` made for Linux on a Mac fails where its workspace holds such a package, though it may have written only JavaScript. Naming both platforms and the libc in `supported_architectures` is the remedy. So does a build of a package with a variant for each libc, for a Linux named without a libc on a Mac, and one of a package that excludes another platform the install names. Each tree lacked the package before. A target platform without an `os` and a `cpu` constraint fails any target that holds a left out package, unless it was left out for its libc alone.

Nothing changes for a project whose packages are all JavaScript, for a platform the install names (with its libc, for Linux) of whose packages none excludes another it names, or for one with an `os` and a `cpu` that no left out package is for.

## Capabilities

### Modified Capabilities

- `yarn-dependencies`: what a target does for a platform the install does not name.

## Impact

- `plugin.cjs`, `driver.js`, `node_modules.bzl`, `offline_production.bzl` and `repository.bzl` under `yarn/private/install/`, and `platforms.bzl`, new, which holds the names `offline_production.bzl` had.
- Each install runs again once, as after any change of the ruleset's programs. Its trees come out the same.
- No action is added to a build that works. For a target platform the install lacks, the action that unpacked such a package is one that fails.
