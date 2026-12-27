## Why

Since installs stopped downloading every package, the action of `yarn_production_archive` makes each file of Yarn's cache itself, from the package's tarball, one after another, every time it runs. The action that extracts the package has already made that same file to check it, and thrown it away.

On one consumer's remote workers the archive of 866 such packages went from 67.0 s and 17.4 s of CPU to 108.4 s and 91.2 s of CPU, on two different hosts.

## What Changes

- The action that extracts a package keeps the cache file it made, for an install with `production_cache = True`. It is no action more.
- A package that no tree holds, such as the original of a patched one, gets a small action that makes its cache file alone.
- An archive takes the cache files as inputs, and holds each to `yarn.lock` as it copies it, before Yarn starts. It converts nothing.
- It reads eight at a time.
- Extraction is a target of its own, so that an archive needs no toolchain that builds native packages, and its actions are the same in every configuration (`supports-path-mapping`).

Archives hold the same bytes.

## Capabilities

### Modified Capabilities

- `yarn-dependencies`: where an archive's action has its packages from.

## Impact

- `unpack.js`, `offline_production.js`, `node_modules.bzl`, `offline_production.bzl` and `repository.bzl` under `yarn/private/install/`; `cache.js` goes.
- Extraction's program changes, so each package that a build needs is extracted once more. The trees come out the same, so nothing that depends on them runs again.
- A remote cache holds each package's cache file beside its tree.
- An archive's inputs are the cache files, which are larger than the tarballs: 294 MB against 49 MB for that consumer.
