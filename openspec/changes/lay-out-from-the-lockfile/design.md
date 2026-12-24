## Context

A `yarn.lock` checksum, such as `10c0/9308…`, is not the tarball's. It is the SHA-512 of the zip Yarn makes from the tarball, after a cache key: cache version 10, compression level 0. Yarn compares it in `Cache.fetchPackageFromCache` (`validateFile`), so today only a running Yarn can check it, and Yarn runs in the install.

Everything below was measured on the consumer's project named in the proposal, with Yarn 4.18.0, on 2026-12-24.

## What was tried first

| Question | Result |
|---|---|
| Can Yarn's zip be made without Yarn? | Yes. All 3,001 tarballs whose entry has a checksum give exactly that checksum, on macOS and Linux arm64. The other 29 give the bytes of the zip Yarn made. 8.7 s for all of them in one process, 5–9.5 s of CPU. |
| Does the layout survive stand-ins? | Yes. All eleven fields of `layout.json` are the same (3,200 packages, 14,380 links, 189 bins), on macOS and on Linux. |
| Must Yarn's checks be turned off for it? | No. Yarn ran with `--check-cache` and `checksumBehavior: throw`, on a lockfile holding the stand-ins' checksums. |
| Do those checks still fire? | Yes. With one patched package's checksum zeroed: `YN0018: resolve@patch:…: The remote archive doesn't match the expected checksum`. |
| How long does the install take? | 62.6 s on macOS under heavy load, 32.1 s in a Linux container. The real one took 593.7 s on the same Mac under similar load. |
| How long does the new action take? | Median 55 ms, against 69 ms for today's, over 100 packages. Today's check found the same tree for all 100. |

Not tried: CI's own machines, Linux x64, Bazel 8, a second project, remote execution.

## Decisions

### Where each check goes

| Lockfile entries | Now | After |
|---|---|---|
| 2,989 `npm:` packages with a checksum, given a stand-in | Yarn, in the install | The package's action, before it writes a file |
| 12 `npm:` packages with a checksum, downloaded by the install: 10 patch sources and 2 named in `build` | Yarn, in the install | The same; the 2 also in their action |
| 9 patched packages with a checksum | Yarn, in the install | The same |
| 1 patched package for some platforms only (`fsevents`), without a checksum | Its source's checksum and its patch's hash | The same |
| 29 packages for some platforms only, for which Yarn writes no checksum | Nothing in the lockfile; the pin's integrity, and a comparison with Yarn's tree | The pin's integrity, and Yarn's own unpacking in the package's action |
| Cache files of an archive | Yarn, in the install, and mostly again in the archive's action | The archive's action, before Yarn starts, and Yarn as now |

2,989, 12 and 9 are all 3,010 checksums in the file. Each tarball is still held to its pin's integrity by Bazel's downloader before any of this.

The install writes, for each package, its checksum, or that Yarn must unpack it, or an archive of Yarn's own tree. A package with none of the three is an error in the install and again at analysis. So is a lockfile entry that was given a stand-in and that no package's action checks. No package can then go unchecked because something was forgotten.

An entry with neither a checksum nor `conditions` is not one Yarn writes, but Yarn accepts it, even with `--immutable --check-cache`, and works the checksum out. The install downloads such a package, and gives its action the checksum Yarn worked out.

What is weaker: a wrong checksum of a package nobody builds is no longer reported. Building `:node_modules` checks every package, as does Yarn's own `yarn install --immutable --check-cache`.

### Yarn is given a lockfile it can check

Yarn's checksum of a stand-in is not the project's. Setting `checksumBehavior: ignore` would also stop the check of the patched packages. Instead the staged copy of `yarn.lock` gets the stand-ins' checksums, and every setting stays as strict as now. The real packages keep theirs.

The copy is Yarn's alone. The lockfiles written for package-script runs and archives must hold the project's checksums, so the driver puts those back and fails if a stand-in's is left.

### The action makes Yarn's zip itself

`convert.js` does what `tgzUtils.extractArchiveTo` and Yarn's zip writer do with a tarball: which entries are left out, modes 0644 and 0755, one fixed time, directories made for parents, entry order, stored and not compressed.

A copy of Yarn's code would normally drift. This one cannot do so unseen, because the lockfile's checksum covers every byte of its output: names, order, modes and contents. Yarn cannot change the format either without changing its cache key, since every existing lockfile would then fail. `convert.js` is used for the key `10c0` alone.

When `convert.js` refuses a tarball, or gives another checksum, the same action asks the pinned Yarn for the zip through `tgzUtils.convertToZip`, which `@yarnpkg/core` exports to plugins, and holds that to the checksum. If it differs too, the build fails with the package and both checksums. So a gap in `convert.js` costs time, and never accepts a package or refuses a good one. The archive's action does the same. Yarn's bundle becomes an input of the action, so a new Yarn version unpacks every package again.

This replaces `bsdtar`, the file manifests and `extract.js`'s comparison for these packages.

### The 25 tarballs that are not plain

These are the ones today's reader leaves to `bsdtar`. They need no route of their own: `convert.js` gives Yarn's exact bytes for all 25. The checksum is their comparison, and it is stricter than today's, which ignores modes.

The 29 packages without a checksum have nothing to compare with, so `convert.js` is not trusted with them, though it gave the right bytes for each. Their action always takes Yarn's own unpacking. At about 0.7 s each (1.9 s for a 50 MB one), that is some 20–30 s of machine time, spread over 29 actions that are cached.

### Patched packages stay in the install

A patched package's lockfile entry names the hash of its patch, so changing a patch runs the install again whatever is done here. Their sources are 10 tarballs. Yarn applies the patches and checks the results, and the package is archived as now.

### Archives make their own cache

An archive's action takes the tarballs of the packages it needs and makes the cache with `convert.js`. It holds each file to the lockfile's checksum itself, before Yarn starts, and refuses a link inside a package, as a package's action does.

Yarn's own check there is not enough. Yarn skips the checksum of a package that has `conditions` and is optional for all its dependents in that run (`Cache.ts`, `Project.ts`). `yarn workspaces focus` empties the other workspaces' manifests, so a package that one workspace requires and the archived one has as optional goes unchecked, though the lockfile has its checksum. In a trial, a cache file made from another tarball failed one workspace's focus with `YN0018` and was installed by the other's. Today the install has already checked it.

Yarn then reads the cache with `checksumBehavior: throw` against the project's lockfile, as now. No action is added, and the inputs shrink: 429 MB of tarballs for 1,671 MB of cache files over the whole project. Patched packages' cache files come from the install, and those of packages without a checksum from their own action.

### What each route costs

Starting Yarn to unpack one small package took 0.66–0.83 s, 0.25 s of it CPU, on a loaded Mac.

| Route | Actions added | Yarn starts | Machine time for them |
|---|---|---|---|
| Patched: in the install (**chosen**) | 0 | 0 | none |
| Patched: an action each | 9 | 9 | 6–7 s |
| Production archive: cache made in its action (**chosen**) | 0 | 0 | about 1.5–3 s of CPU |
| Production archive: Yarn per package | 871 | 871 | 10–12 min |
| Development archive: the same, chosen | 0 | 0 | about 5–8 s of CPU |
| Development archive: Yarn per package | 2,653 | 2,653 | 29–37 min |
| Packages without a checksum: Yarn per package (**chosen**) | 0 | 29 | 20–30 s |

`convert.js` gave every checksum in this project. Any it did not would start Yarn once more, in the package's action and in each archive with it.
The archive figures scale the 5–9.5 s measured for all 3,030 packages by their number.

### When every real package is still used

Some installs have Yarn or a plugin read packages' files, and stand-ins would give them wrong answers:

- `production` and `hoisted`: Yarn's node-modules linker reads the files, and `production.js` compares its tree with the install's byte for byte.
- Project plugins: a plugin's code may read anything, and nothing could tell that it had.
- A cache key other than `10c0`: `convert.js` cannot give those checksums.

Such an install downloads and checks everything while it is fetched, as now. The driver then compares each real package with what `convert.js` makes of its tarball, and records a checksum for its action, or archives Yarn's tree if they differ. The packages' actions are therefore the same in both cases. The install keeps Yarn's cache files for its archives, as now, so an archive never makes a file for a key `convert.js` does not know. Each of these is something the consumer set, and the log says which one applied. No setting turns stand-ins off by hand.

### Links and names that collide

A link inside a package is refused by its action, with today's message. Two names that differ only by case are both written on Linux. On a file system that cannot hold both, the action fails and names them, as Yarn's own install does there (`EEXIST`). Neither occurs in the project measured.

## How it is tested

Each test is written first and seen to fail.

| What | Test |
|---|---|
| `convert.js` gives Yarn's bytes | Unit: tarballs of every entry type, long and non-ASCII names, repeated entries, odd modes; the expected zips are made by the pinned Yarn in the test, not stored |
| A wrong checksum fails the package's action | Integration: change one digit in `yarn.lock`. The install is fetched, the build of a target using the package fails naming it and both checksums, and a target not using it builds |
| The same for a package with peers | The same test |
| A wrong checksum of a patched package, a patch's source, or one named in `build` | Integration: fetching fails, one case each |
| A wrong checksum in an archive | Integration: the build fails naming the package |
| The same where Yarn would not check | Integration: a package with `conditions`, required by one workspace and optional in the archived one. The build fails; without the action's own check it passes |
| A link inside a package in an archive; two names that differ by case | Integration: refused; the second on macOS |
| A lockfile entry with neither checksum nor `conditions` | Integration: installs, and the lockfiles handed on hold the project's checksum |
| An archive with another `compressionLevel` | Integration: the same bytes as before the change |
| Yarn is asked when `convert.js` is wrong | Unit, for a package and for an archive: `convert.js` replaced by one that drops a file, flips a mode or refuses. The tree is still right, and with a wrong checksum it still fails |
| No package without a check | Unit and analysis: a package with no checksum, no Yarn and no archive is refused, and a stand-in no action checks |
| Lockfiles handed on | Integration: a run's and an archive's `yarn.lock` hold the project's checksums only |
| The same layout from stand-ins | Integration: a project with peers, bins, a patch, a `build` package, other-platform packages and nested workspaces, laid out both ways, gives the same `layout.json`, archive graph, platform list and runs' lockfiles |
| Little is downloaded | Integration: fetching the install alone asks the test registry for patched sources and `build` packages only |

## What has not been covered yet

| Area | Plan |
|---|---|
| Linux | Conversion and layout were tried on arm64. All the tests run on Linux x64 in CI |
| macOS | All the tests run in CI |
| Bazel 8 | The checksum, layout and archive tests also run under 8.3.0, with the pinned Bazel 8 the integration tests have |
| A second project | `e2e/install`, and the mixed project above. Before merging, the consumer's own project: every package built from its tarball before and after, trees compared |
| Project plugins | Out of scope for stand-ins, for the reason above. A test holds that such an install downloads every package and gives the same layout as now |
| `production`, `hoisted` | Out of scope for stand-ins, for the reason above. Their present tests must pass unchanged |
| Remote execution | There is no remote executor here. Sandboxed runs show the inputs are declared; the consumer's CI is the first real run |

## Expected, and how it will be judged

These are guesses until CI measures them: the fetch goes from 426 s to 50–75 s, and the number of package actions stays the same. The archives' wait for remote storage (141.3 s and 43.3 s) falls, to about a quarter if it follows the bytes. It may instead follow the number of files, which does not change.

If the trees differ for any package of the consumer's project, or the fetch takes more than 150 s in CI, I stop and report.

## Rejected

- **Turning checksums off in the install** and checking only in actions: patched packages would go unchecked.
- **Yarn in every package's action**: some 35–40 minutes of machine time for what takes seconds.
- **Keeping `bsdtar` and adding a checksum check**: `bsdtar`'s tree is not what the checksum covers, so the comparison would have to stay.
- **A cache file from every package's action**, for archives: 1.7 GB more in remote storage, and the archives' inputs no smaller.
- **Recording checksums for the 29 in the pin file**: every consumer would have to pin again, to save 20–30 s once.
