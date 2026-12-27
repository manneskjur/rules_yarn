## Extraction writes the cache file

`unpack.js` has the zip in memory, with its checksum checked, when it writes the tree. Writing it to a second output cost nothing that could be measured: 865 packages in a Linux container with 4 CPUs, one process each, took 111 s of CPU for the trees and 104 s for trees and zips, one run each.

An action per zip, apart from extraction, took 97 s for the zips alone: each starts Node.js and Yarn's converter. Converting them in one process takes 4.3 s, but in the archive's action, so on every run. Several converters in that action take more CPU still.

Yarn installs a package with peers once for each set of them. The first extraction of a tarball writes the zip.

## Packages without a tree

An archive takes some packages the install lays out nowhere: the original of each patched package, which Yarn reads to resolve the patch. The 10 of the consumer measured here are all such. A package for none of the install's platforms has no file in Yarn's cache at all (`Project.fetchEverything`, `disabledLocators`), so there is none to make. `YarnZip` makes the file of each, with the same program. So an archive has one way to get every file that comes from a tarball, and `cache.js` and the conversion in `offline_production.js` go.

A patched package's own file is made by the install, as before, since only Yarn applies patches.

## The archive checks each file

The action hashes every file against the checksum `yarn.lock` records before Yarn starts. Yarn hashes them too, but for a package that is for some platforms only and optional everywhere it checks (`Cache.fetchPackageFromCache`, `unstablePackages`). One without a recorded checksum is held to its tarball's integrity, and to being whole, where it was made.

The first that does not match fails the action. What was copied is in the action's temporary directory, which is removed.

## Copies, eight at a time

Yarn opens each file two or three times and reads all of it each time. A link, or a cache directory of links, would send each of those reads to the action's inputs, which a remote worker may fetch when they are read. A copy reads each once, and the hash needs that read.

One run on a consumer's worker that had none of the files waited 42.7 s of 67.0 s for storage, reading one file after another. Reads at the same time wait together. The number is `_READERS` in `offline_production.bzl`, given to Node.js as `UV_THREADPOOL_SIZE`: its file API waits on that many threads, four unless told (nodejs.org, `cli.html`). Eight reads of pipes that each wait for the last to be written end with eight threads, and not with four. The driver reads as many files as the variable says, so the number is stated once. In the container the copy and hash of 865 files took 1.0–1.3 s one at a time and 0.4–0.5 s eight at a time.

It is not an attribute: nothing about a project says what it should be.

## Path mapping

`YarnExtract` and `YarnZip` name each file as an argument of its own, and have `supports-path-mapping`. With `--experimental_output_paths=strip`, which the rules do not need, one configuration's result is another's.

## Limits

- An archive in a configuration where no tree was built extracts the packages it takes, trees included, though it uses the zips alone.
- An install with `production_cache` has Bazel download the tarballs of those few packages for its tree too, since one target makes both.
- How much sooner the parallel reads finish on a remote worker is not measured.
