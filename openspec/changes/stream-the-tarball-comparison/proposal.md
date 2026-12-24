## Why

An install of a consumer's project, 3,200 packages, takes 574–970 s in 12 of 120 CI profiles. In a local run about 41% was the driver's loop that decides what each package is built from. For each it extracted the tarball to disk, hashed the copy, compared that with Yarn's tree and deleted it.

The comparison is needed. bsdtar and Yarn give other trees for some tarballs, and Yarn's checksum, of its own cache file, does not show which. Without it such a package fails its build action, where it now falls back to an archive. But most of its time is not comparing. On 400 of the project's tarballs, on an M-series Mac with a warm cache:

| Step, per package | Time |
|---|---|
| Walk Yarn's tree | 0.7 ms |
| Hash Yarn's tree | 2.2 ms |
| List the tarball, a process | 6.7 ms |
| Extract it to disk, a process | 19.4 ms |
| Hash the copy | 2.2 ms |
| Delete the copy | 5.9 ms |
| Read the tarball from memory and hash its entries, in place of the last four | 1.5 ms |

On the project's whole install, both on that Mac with other work beside them, this phase took 114.4 s before and 38.9 s after, and the install 285.6 s and 222.7 s. All 6,672 entries of the install repository were the same, links and modes included.

## What Changes

- The driver first reads a tarball from memory. When it holds only plain files and directories, whose headers and names Yarn and bsdtar read alike, and they are exactly Yarn's tree, the package is built from it, with no process and no copy on disk. Any other tarball is decided as before. So no decision changes, nor does any file of the install repository.
- The log says how long a successful install took once its tarballs were fetched, by phase, with the time Yarn gives each of its own steps. No file does, so that two fetches still give the same bytes.

## Rejected

- **Removing the comparison**: see above.
- **Running the old comparison in parallel**: it is the same work and as many writes, and takes several of the client's CPUs from the build beside it.
- **Both**: what is left is mostly reading and hashing Yarn's tree. The times in the log will say whether it is worth worker threads.

## Impact

`yarn/private/install/extract.js`, `driver.js` and `repository.bzl`; `extract_test`, `driver_test` and `install_tarballs_test`; README. The build action's own check is unchanged, so a wrong decision would fail a build, not give another tree.

## File modes

Yarn makes a file 0755 when its tarball entry has any execute bit, and 0644 otherwise (`extractArchiveTo` in the 4.18.0 bundle). bsdtar keeps the entry's bits, less the umask. So the two differ for an entry that its group or others may execute and its owner may not, such as 0654: Linux judges the owner by the owner's bits alone, so under any umask the owner may execute Yarn's file and not bsdtar's. In every other case the owner may execute both or neither.

A tarball with such a file is left to bsdtar, so reading it from memory never vouches for a tree Yarn would make otherwise. The comparison that then decides does not look at modes, as before, and still builds the package from its tarball. Whether it should compare that bit is a separate question, not settled here. None of 187,756 files of 2,917 packages in the project above is one.
