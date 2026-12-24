## Context

A `yarn.lock` checksum, such as `10c0/9308…`, is not the tarball's. It is the SHA-512 of the zip Yarn makes from the tarball, after a cache key: cache version 10, compression level 0. Yarn compares it in `Cache.fetchPackageFromCache` (`validateFile`), so today only a running Yarn can check it, and Yarn runs in the install.

Everything below was measured on the consumer's project named in the proposal, with Yarn 4.18.0, on 2026-12-24.

## What was tried first

| Question | Result |
|---|---|
| Can Yarn's zip be made without starting Yarn's CLI? | Yes, with Yarn's own code (below). All 3,001 tarballs whose entry has a checksum give exactly that checksum, on macOS and Linux arm64. The other 29 give the bytes of the zip Yarn made. |
| Does the layout survive stand-ins? | Yes. All eleven fields of `layout.json` are the same (3,200 packages, 14,380 links, 189 bins), on macOS and on Linux. The linker takes `bin`, conditions and peers from the lockfile. |
| Must Yarn's checks be turned off for it? | No. Yarn ran with `--check-cache` and `checksumBehavior: throw`, on a lockfile holding the stand-ins' checksums. |
| Do those checks still fire? | Yes. With one patched package's checksum zeroed: `YN0018: resolve@patch:…: The remote archive doesn't match the expected checksum`. |
| How long does the install take? | 62.6 s on macOS under heavy load, 32.1 s in a Linux container. The real one took 593.7 s on the same Mac under similar load. |

Not tried: CI's own machines, Linux x64, Bazel 8, a second project, remote execution.

## Decisions

### Yarn's own code makes the zip

Yarn converts tarballs in a worker thread. The worker's whole program is one file of the `@yarnpkg/core` package, `lib/worker-zip/index.js`: 157 KB that needs nothing but Node.js, and holds `tar`, `extractArchiveTo` and `@yarnpkg/libzip`. It takes a tarball, a path and a compression level, and writes the zip. The worker inside the pinned `yarn.js` is byte for byte the same program.

The ruleset fetches that package at the version the pinned Yarn was built from (`@yarnpkg/core` 4.9.1 for 4.18.0), by its integrity digest, recorded beside Yarn's own in `versions.bzl`. The action starts the worker with Node.js's `worker_threads`, as Yarn does. No CLI, configuration or plugin is loaded.

An earlier draft had `convert.js`, a zip writer of our own. Compared over 60 packages, each in a process of its own:

| | `convert.js` | Yarn's worker | Yarn's CLI with a plugin | Today's `bsdtar` action |
|---|---|---|---|---|
| Whose code writes the zip | Ours | Yarn's | Yarn's | None: it makes no zip and checks no checksum |
| Median per package | 35–41 ms | 76–105 ms | 660–830 ms (one package) | 40 ms |
| Of that, Node.js starting | 25–31 ms | 25–31 ms | 25–31 ms | 25–31 ms |
| Checksums matched | 3,001 of 3,001 | 3,001 of 3,001 | the same code | not applicable |
| Compression levels | 0 only | all; 0, 7 and `mixed` gave the CLI's bytes | all | not applicable |
| If it cannot read a tarball | Must ask Yarn | It is Yarn | It is Yarn | An archive |
| Memory, small package / 50 MB one | not measured | 78 MB / 428 MB | not measured | not measured |

**Yarn's worker is chosen.** It costs about 40–65 ms more per package than `convert.js`: two to three and a half minutes of machine time over all 3,000, spread over the executors, and only when they all run. For that there is no format of ours to maintain, no fallback, and no special route for any package.

**Its risk:** `@yarnpkg/core` does not list that file in its `exports`, so it is not a published interface, and a later version may move it. It is pinned exactly, and what it makes is held to the lockfile's checksum, so a change shows when Yarn's version is changed and not in a consumer's build. A test holds the file to be the program inside the pinned `yarn.js`.

**What the worker reports is not trusted.** Given random bytes, a web page or an empty archive, it reports success and writes a zip with no entries. A tarball cut short gives a zip with a file missing or short, and Yarn itself accepts that today. An empty tarball gives no answer at all. So the action fails when:

- the tarball is empty;
- the worker ends without an answer, as Yarn's own pool does, or reports an error;
- the zip does not hold the package's own directory and a `package.json` in it.

This matters most for the 29 packages without a checksum. For the others the checksum would catch it.

**Not a persistent worker, for now.** In one process a package takes about 4 ms of CPU, so a Bazel persistent worker would save some 70 ms each. But Bazel uses one only for actions it runs locally, and this consumer's run remotely. It would add the worker protocol, and state kept between packages, to save about 20 s on ten cores in a full local rebuild. The action takes its arguments from a file, which such a worker needs, so it can be added later.

### The tree is written from the bytes that were hashed

The action reads the zip into memory once. It hashes that buffer, compares the result with the lockfile's checksum, and only then writes the tree, reading the entries from the same buffer. Nothing else is a source of names, modes or contents: not the tarball, nor the worker's messages, nor a second read of the file.

Reading it back is a few lines over the zip's own directory, with Node.js's `inflateRaw` for compressed entries, and each entry's CRC-32 is checked. The entries read must fill the zip's directory exactly, and be as many as it says. A zip of 65,535 files or more keeps its count elsewhere (zip64). The trial's reader lost files there without an error although the checksum matched, so the action follows those records or refuses the package. `bsdtar` can read it too, and gave the same trees in about the same time, but it silently merges names that collide and needs a second process.

The action refuses, on every platform:

- a link inside a package, with today's message;
- two names that differ only by case or Unicode normalisation, directories included, so that what is built never depends on the executor's file system;
- an entry outside the package's own directory.

This refuses packages that install today: colliding files on Linux, and on macOS too directories such as `Foo/` and `foo/`, which Yarn merges there. `extract.js` compares names as well, but over the tarball's own list, which rarely names directories. None of the 3,030 tarballs has a collision.

### Where each check goes

| Lockfile entries | Now | After |
|---|---|---|
| 2,989 `npm:` packages with a checksum, given a stand-in | Yarn, in the install | The package's action, before it writes a file |
| 12 `npm:` packages with a checksum, downloaded by the install: 10 patch sources and 2 named in `build` | Yarn, in the install | The same; the 2 also in their action |
| 9 patched packages with a checksum | Yarn, in the install | The same |
| 1 patched package for some platforms only (`fsevents`), without a checksum | Its source's checksum and its patch's hash | The same |
| 29 packages for some platforms only, for which Yarn writes no checksum | The pin's integrity, and a comparison with Yarn's tree | The pin's integrity, and Yarn's own zip as the only source of the tree, refused if it is not a package |
| Cache files of an archive | Yarn, in the install, and mostly again in the archive's action | The archive's action, before Yarn starts, and Yarn as now |

2,989, 12 and 9 are all 3,010 checksums in the file. Each tarball is still held to its pin's integrity by Bazel's downloader before any of this.

**No bytes of a package reach an output without passing its check.** For the 29 without a checksum, that is the pin's integrity. What the install itself writes comes from the lockfile, from stand-ins, or from the packages Yarn has checked there. `.bin` entries are links, made from the lockfile's `bin`, to files that an action checked. The install runs no package's code. A native build takes the checked tree.

The install writes, for each package, its checksum, or that it has none, or an archive of Yarn's own tree. A package with none of the three is an error in the install and again at analysis. So is an entry that was given a stand-in and that no package's action checks.

An entry with neither a checksum nor `conditions` is not one Yarn writes, but Yarn accepts it, even with `--immutable --check-cache`, and works the checksum out. The install downloads such a package, and gives its action the checksum Yarn worked out.

What is weaker: a wrong checksum of a package nobody builds is no longer reported. The coordinating session accepted this on 2026-12-24, on the condition in bold above. Building `:node_modules` checks every package, as does Yarn's own `yarn install --immutable --check-cache`.

### The cache key is read from each entry

A checksum's own prefix says how its zip was made: `10c0/` at level 0, `10c7/` at level 7, `10/` at Yarn's `mixed`. The action makes the zip at the level its entry's prefix names, and never looks at `compressionLevel`.

The install refuses an entry whose prefix is not its own cache key, or that has none, and names it. Yarn refuses these today: `YN0018` for another prefix, `YN0028` for none. The refusal has to be explicit, because giving Yarn the stand-in's checksum would hide them. Accepting a mixed lockfile instead would not work in an archive, where Yarn does not look for a file of another level (`isChecksumCompatible`) and stops with `YN0056`.

### Yarn is given a lockfile it can check

Yarn's checksum of a stand-in is not the project's. Setting `checksumBehavior: ignore` would also stop the check of the patched packages. Instead the staged copy of `yarn.lock` gets the stand-ins' checksums, made with the same worker and the install's own cache key, and every setting stays as strict as now. The real packages keep theirs.

The copy is Yarn's alone. The lockfiles written for package-script runs and archives, and the checksum given to each package's action, must be the project's. The driver takes them from the project's lockfile, then fails if any stand-in's checksum is left in anything it writes.

The names of Yarn's cache files, which the archives use, hold a hash of the package's locator. With `enableMirror` on, Yarn would put part of the checksum there instead, which would be the stand-in's. The install and the archives set `YARN_ENABLE_MIRROR=false` already; this now depends on it, so the code will say so and a test will hold it.

`buildOf`, which reads a package's manifest for its build scripts, is not run for a stand-in. Only packages named in `build` need its answer, and those are real.

### Patched packages stay in the install

A patched package's lockfile entry names the hash of its patch, so changing a patch runs the install again whatever is done here. Their sources are 10 tarballs. Yarn applies the patches and checks the results, and the package is archived as now.

### Archives make their own cache

An archive's action takes the tarballs of the packages it needs and makes the cache with one worker, each file at the level its entry names. It applies all the checks of a package's action to each, before Yarn starts. The bytes hashed are the bytes written to the cache.

Yarn's own check there is not enough. Yarn skips the checksum of a package that has `conditions` and is optional for all its dependents in that run (`Cache.ts`, `Project.ts`). `yarn workspaces focus` empties the other workspaces' manifests, so a package that one workspace requires and the archived one has as optional goes unchecked, though the lockfile has its checksum. In a trial, a cache file made from another tarball failed one workspace's focus with `YN0018` and was installed by the other's. Today the install has already checked it.

Yarn then reads the cache with `checksumBehavior: throw` against the project's lockfile, as now. No action is added, and the inputs shrink: 429 MB of tarballs for 1,671 MB of cache files over the whole project. Patched packages' cache files come from the install.

One worker made all 3,030 zips in 15.8 s, 13.2 s of it CPU, with up to 1.8 GB of memory. The action's memory will be measured in CI; if it matters, the worker is started again every few hundred packages.

### What each route costs

| Route | Actions added | Yarn CLI starts | Machine time for them |
|---|---|---|---|
| Patched: in the install (**chosen**) | 0 | 0 | none |
| Patched: an action each | 9 | 9 | 6–7 s |
| Production archive, 871 packages: cache made in its action (**chosen**) | 0 | 0 | about 4 s of CPU |
| Production archive: the CLI per package | 871 | 871 | 10–12 min |
| Development archive, 2,653 packages: cache made in its action (**chosen**) | 0 | 0 | about 12 s of CPU |
| Development archive: the CLI per package | 2,653 | 2,653 | 29–37 min |

The chosen archives' figures scale the 13.2 s by the number of packages.

**Changing Yarn's version** can run every package's action again, about 3,000 of them and four to five and a half minutes of machine time, because the worker's file is their input. It does so only if that file changed: it is the same in `@yarnpkg/core` 4.6.0, 4.7.0, 4.8.0, 4.9.0 and 4.9.1. The trees come out the same, so nothing after them runs again. Today's actions do not depend on Yarn's version.

### When every real package is still used

Some installs have Yarn or a plugin read packages' files, and stand-ins would give them wrong answers:

- `production` and `hoisted`: Yarn's node-modules linker reads the files, and `production.js` compares its tree with the install's byte for byte.
- Any plugin that Yarn's own configuration reports loading, other than rules_yarn's and those bundled in the pinned Yarn. Its code may read anything, and nothing could tell that it had. The plan step asks Yarn, so this does not rest on the `local_plugins` and `external_plugins` attributes. It compares the plugin objects Yarn has loaded with the bundled ones, not their names: a project's plugin with a bundled one's name replaces it, and Yarn still reports it as built in.

Such an install downloads and checks everything while it is fetched, as now, and the packages' and archives' actions are the same as for any other. Each of these is something the consumer set, and the log says which one applied. No setting turns stand-ins off by hand.

## How it is tested

Each test is written first and seen to fail.

| What | Test |
|---|---|
| The tree is Yarn's | A corpus, run in CI against the pinned Yarn, which installs the same tarballs in the test: PAX headers, GNU long names, base-256 sizes, hard links, directories with data, repeated entries, odd modes, non-ASCII names, absolute and `..` paths, and an `npm:` alias, whose directory in the zip is named after the real package. The action's tree and checksum must be Yarn's, or both must refuse |
| Reading the zip | Unit: levels 0, 7 and `mixed`; more than 65,535 entries; a bad CRC, a count that is wrong and an entry outside the package are refused |
| A tarball that is not a package | Unit, with and without a checksum: random bytes, a web page, an empty archive, a cut gzip stream and an empty file are refused, and none hangs |
| The tree comes from the hashed bytes | Unit: the zip on disk is changed after it is read; the tree does not change |
| The worker is Yarn's | Unit: its program is the one in the pinned `yarn.js` |
| A wrong checksum fails the package's action | Integration: change one digit in `yarn.lock`. The install is fetched, the build of a target using the package fails naming it and both checksums, and a target not using it builds |
| The same for a package with peers, and for a target that uses only a `.bin` entry | The same test |
| A wrong checksum of a patched package, a patch's source, or one named in `build` | Integration: fetching fails, one case each |
| A wrong checksum in an archive | Integration: the build fails naming the package |
| The same where Yarn would not check | Integration: a package with `conditions`, required by one workspace and optional in the archived one. The build fails; without the action's own check it passes |
| Links, and colliding names of files and of directories | Refused by a package's action and by an archive's, on Linux and macOS |
| Entries of several cache keys | Integration: an entry of another prefix, and one without any, is refused and named. A project whose `compressionLevel` is not 0 installs, archives, and fails on a wrong checksum |
| A lockfile entry with neither checksum nor `conditions` | Integration: installs, and the lockfiles handed on hold the project's checksum |
| No package without a check | Unit and analysis: a package with no checksum, no mark that it has none and no archive is refused, and a stand-in no action checks |
| No stand-in's checksum left | Unit: one left in a package's checksum, a run's lockfile or an archive's fails the install |
| Cache file names | Integration: an archive builds from a stand-in install; with the mirror on, the names differ and the test fails |
| The same layout from stand-ins | Integration: a project with peers, bins, a patch, a `build` package, other-platform packages and nested workspaces, laid out both ways, gives the same `layout.json`, archive graph, platform list and runs' lockfiles |
| Little is downloaded | Integration: fetching the install alone asks the test registry for patched sources and `build` packages only |
| Plugins | Integration: with a plugin loaded, every package is downloaded and the layout is as now; the same with one that takes a bundled plugin's name |

## What has not been covered yet

| Area | Plan |
|---|---|
| Linux | Conversion and layout were tried on arm64. All the tests run on Linux x64 in CI |
| macOS | All the tests run in CI |
| Bazel 8 | The checksum, layout and archive tests also run under 8.3.0, with the pinned Bazel 8 the integration tests have. The rule now learns which tarballs it needs from its plan step; both versions must do so without running that step twice |
| A second project | `e2e/install`, and the mixed project above. Before merging, the consumer's own project: every package built from its tarball before and after, trees compared |
| Plugins, `production`, `hoisted` | Out of scope for stand-ins, for the reasons above. Their present tests must pass unchanged |
| Remote execution | There is no remote executor here. Sandboxed runs show the inputs are declared; the consumer's CI is the first real run |

## Expected, and how it will be judged

These are guesses until CI measures them: the fetch goes from 426 s to 50–75 s, and the number of package actions stays the same, each some 35–65 ms longer than today's. The archives' wait for remote storage (141.3 s and 43.3 s) falls, to about a quarter if it follows the bytes. It may instead follow the number of files, which does not change.

If the trees differ for any package of the consumer's project, or the fetch takes more than 150 s in CI, I stop and report.

## Rejected

- **`convert.js`**: faster, but a copy of Yarn's format to maintain; see above.
- **The whole of `@yarnpkg/core`**, for its exported `tgzUtils.convertToZip`: it loads its 26 direct dependencies and theirs, to run the same worker.
- **Taking the worker out of `yarn.js`**: the same program, but found by searching a minified bundle.
- **Turning checksums off in the install** and checking only in actions: patched packages would go unchecked.
- **Keeping `bsdtar` and adding a checksum check**: `bsdtar`'s tree is not what the checksum covers, so the comparison would have to stay.
- **A cache file from every package's action**, for archives: 1.7 GB more in remote storage, and the archives' inputs no smaller.
