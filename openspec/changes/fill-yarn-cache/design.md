## Context

Measured on 2026-12-26 with the inputs of a real install: 3022 packages, 3010 of them stand-ins, 74 workspaces. It was replayed in a Linux arm64 container of 4 CPUs, with Node.js 24.21.0 and Yarn 4.18.0. Three runs of each, alternating:

| | Before | After |
|---|---|---|
| Whole install | 12.4, 12.7, 12.5 s | 7.3, 6.1, 6.3 s |
| CPU time | 20.0, 20.2, 20.1 s | 10.9, 9.5, 9.9 s |
| Stand-ins and configuration | 2.6, 2.9, 2.5 s | 0.5, 0.5, 0.6 s |
| Yarn's fetch step | 2.4, 2.4, 2.4 s | 0.8, 0.8, 0.8 s |

The install repository is the same, file for file.

The time is work, not the disk: the whole install makes no `fsync` (`strace -f -c`).

## Decisions

### The stand-ins are written with `@yarnpkg/libzip`

A plugin gets it from the running Yarn, like `@yarnpkg/core` (`getDynamicLibs`, Yarn 4.18.0). So the zip is written by the code that reads it, and the file's name (`Cache.getLocatorPath`), cache key and hash are Yarn's too. No format of ours is involved.

The alternative was the converter the packages' actions use, which takes a tarball. For the 3010 stand-ins:

| | Two runs |
|---|---|
| Converter, making the zips alone | 0.93, 0.75 s |
| `ZipFS`, writing them to the cache too | 0.24, 0.19 s |

The zips need not be those the converter makes: Yarn's copy of `yarn.lock` is given the checksums of the ones written.

### `--check-cache` goes

With it, Yarn fetches a package again although the cache has it. Without it, Yarn still hashes each file it takes from the cache and compares the result with `yarn.lock`, under `checksumBehavior: throw` (`Cache.fetchPackageFromCache`). It does not hash one for some platforms only (`conditionalLocators`) that is in the cache already. With the flag it compared such a file with the one it fetched again, and never with `yarn.lock`; both came from the same stand-in. A stand-in for one holds nothing that is handed on, and the package's action checks the package. What the flag adds is a refusal where the cache key differs, which Yarn would otherwise take for an upgrade. The plan step refuses that before the install (`check.js`, `checksumErrors`), and so does the comparison below.

### Yarn's copy of `yarn.lock` must come out as it went in

`--immutable` compares the lockfile before the fetch step, and Yarn writes it again after. So the driver compares the bytes. Two differences are allowed, since such projects install today (`install_checksums_test`):

- An entry without a checksum that should have one: Yarn writes the one it works out. The package is a downloaded one, held to its pin's integrity, or one Yarn patched, whose source and patch are held to theirs.
- An entry with a checksum beside `conditions`, left from when the package was required: Yarn drops it. The package's action holds the package to it.

Only those lines of those entries may differ. A checksum on a workspace's own entry, which Yarn never writes, installed before and is now refused.

The hoisted install, also `--immutable`, is held to the same. A production focus is not: it drops dependencies, and with them entries.

### An entry is written once

Each workspace's run lockfile holds the entries it reaches, and Yarn wrote every one anew for each. An entry's text depends on its package and on which of its descriptors are reached, so it is written once for each such pair, by `Project.generateLockfile`, and the lockfiles are put together in the order Yarn uses. A test holds each to the one Yarn writes in one go.

### One start of Yarn reads the settings

The plugin's command reports each as `yarn config get --json` does. `yarn config --json` would not do: it prints `packageExtensions` as `{}`, so that two different ones compare equal.

## Risks / Trade-offs

- **The link step is as before**, and swings with the load. With eight busy processes on the same 4 CPUs it took from 2 to 65 s for like amounts of work, before and after.
- **How entries are put together follows Yarn's format** at the pinned version. The driver fails on a form it does not know, and the test shows a changed order.
