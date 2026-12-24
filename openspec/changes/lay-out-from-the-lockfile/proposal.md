## Why

Fetching an install downloads and unpacks every package before any target can be built. For a consumer's project (3,200 installed packages, 3,030 tarballs, 3,214 lockfile entries), the last measured CI run spent 426.1 s in it: 327.7 s in Yarn's install, 55.7 s deciding what each package is built from, 25.4 s deleting Yarn's files, 14.8 s reading the configuration. Any edit to the lockfile or to a dependency field pays all of it again. The unpacked files are then thrown away: an action per package unpacks the same tarball.

Yarn's pnpm linker takes where packages go, and the links between them, from the lockfile. It reads a package's own files only to copy them and to see whether the package has a build. So Yarn can lay the project out from small stand-ins, and each package can be checked by the action that unpacks it.

## What Changes

- **The install** gives Yarn a stand-in tarball, holding a `package.json` with a name and a version, for each package whose files it does not need. It downloads only the sources of patched packages and the packages named in `build`: 12 of 3,030 for the project above, 23.3 MB of 429 MB.
- **Each package's action** makes the zip whose SHA-512 the lockfile records, with Yarn's own converter and without starting Yarn's CLI. It holds the zip to the lockfile's checksum, then writes the package from those same bytes. A mismatch fails the build.
- **Archives** take tarballs in place of Yarn's cache files, make the cache in the action, and hold every file of it to the lockfile's checksum before Yarn starts.
- **BREAKING**: a wrong lockfile checksum, or a link inside a package, fails the build of what uses that package and no longer the fetch of the whole install. For patched packages, their sources and those named in `build`, a wrong checksum still fails the fetch.
- **BREAKING**: a package holding two names of files or directories that differ only by case or Unicode normalisation is refused on every platform. Linux installs all of these today, and macOS those where only directories differ.
- An install that sets `production` or `hoisted`, or loads a Yarn plugin, is still laid out from every package's real files.

## Impact

`driver.js`, `plugin.cjs`, `extract.js`, `repository.bzl`, `node_modules.bzl`, `offline_production.{bzl,js}` in `yarn/private/install/`, and `versions.bzl`, which gains `@yarnpkg/core`; README. No public label, attribute or provider changes. Every `YarnExtract` action has a new key, so each runs once more after the upgrade.

## Not in this change

Building one target still makes Bazel fetch every package's tarball, since one target names them all. A target per package would end that, and is a change of its own. This one does not need it, and does not get in its way.
