## Why

Fetching an install spends most of its time on work it does twice or more. For a project of 3022 packages, Yarn's fetch step took 48.0 s of the 118.6 s an install took on a busy CI machine, and 2.4 s on an idle workstation. The driver made a zip of each of 3010 stand-ins to learn its checksum, then had Yarn request, convert, hash and copy each again into an empty cache. The plugin then wrote the same lockfile entries for each of 75 workspaces, and the driver started Yarn twelve times to read six settings.

## What Changes

- The stand-ins are in Yarn's cache before it installs, written there by the pinned Yarn's own `@yarnpkg/libzip`. Yarn still checks each against its `yarn.lock`.
- `--check-cache` goes: it would have Yarn fetch each again.
- An install fails when Yarn changed the `yarn.lock` it was given.
- Each entry of the workspaces' run lockfiles is written once.
- The carried settings are read in one start of Yarn for each of the two configurations compared.

What an install produces does not change.

## Capabilities

### Modified Capabilities

- `yarn-dependencies`: what an install refuses of its cache and lockfile.

## Impact

`driver.js`, `plugin.cjs`, `standins.js` and `repository.bzl` under `yarn/private/install/`, their tests and the README. A project whose `yarn.lock` is as Yarn writes it changes nothing.
