## Why

An archive's action gave Yarn its cache as links to the action's inputs. Yarn 4.18.0 opens nearly every cache file it uses three times, and reads the whole of it each time:

1. In the fetch step, for its checksum (`Cache.fetchPackageFromCache`), unless it is of a package only some platforms use, for which `yarn.lock` has none.
2. In the link step, for its `package.json` (the `node-modules` linker's `installPackage`).
3. In the link step again, for its files (the linker's `finalizeInstall`), through a pool of its own of at most 80 open files, each kept for 5 seconds, so that a few are opened again.

A consumer's archive of 213,748 entries uses 2,653 cache files of 1.15 GB. A trace of its action (`strace`, on Linux, 2026-12-24) has 7,983 opens of them and 3.27 GB read: 2.84 times their size. The three places are from the call stacks of the opens of three of the files. A remote worker may serve an input over the network each time. On the consumer's Buildbarn worker the action spent 304 of its 509 s waiting for storage.

The action also took the cache files of every workspace of the project. That archive's action was given 3,018 files, 365 of them other workspaces' alone. An archive of one workspace's production dependencies was given the same 3,018 and used 871.

## What Changes

- The driver copies each cache file it is given into its temporary directory, where Yarn's `cacheFolder` is, so each input is read once.
- An archive's action takes the cache files that the workspaces it is of need, and their development dependencies' only with `production = False`. The install reports which those are, from Yarn's own resolution, with each workspace's dependencies prepared as `yarn workspaces focus` has them (what `Project.preparePackage` does, one dependency at a time), and with the workspaces focus keeps by reading the manifests alone, and the rule selects them as it is analysed. For the two archives above, those are the 2,653 and the 871 files Yarn opens, and no other.

- A dependency that a development one hides is prepared for the archives alone. If Yarn or the install refuses it, the install records that and goes on, and an archive that needs it fails as it is analysed, with the reason. Any other error fails the install. So does a package that should have a cache file and has none.

## Rejected

- **Wrapping `Cache.fetchPackageFromCache` in the ruleset's Yarn plugin**, to copy a file as Yarn first asks for it. It needs no narrower inputs, but Yarn does not document that a plugin may.
- **Yarn's mirror** (`enableMirror`), from which it copies a file its cache lacks. It reads the mirror's file for the checksum and again for the copy.

## Impact

`yarn/private/install/plugin.cjs`, `driver.js`, `repository.bzl`, `offline_production.bzl` and `offline_production.js`, and their tests. An archive's bytes do not change: both archives above have the SHA-256 they had. The install is made again once, since its generated files change.

## Known limits

- An archive can be given a cache file it does not use: where a package from the registry depends on a workspace, that workspace's dependencies are taken too, though `yarn workspaces focus` leaves them out. The archive is the same.
- An archive takes what `packageExtensions` gives any workspace, since Yarn resolves that whatever the archive is of.
- The temporary directory holds the cache files besides the dependencies. For the larger archive above it held 3.05 GB on ext4 when Yarn was done, where it held 1.90; for the smaller, 0.75 GB where it held 0.46.
- On a worker that reads its inputs from its own disk this saves nothing, and the action writes the copies. The larger archive took 42 and 44 s here, and 37 and 46 s before.
- What a remote worker gains is not measured. If the time it waits follows the bytes read, the consumer's 304 s would be about 107.
