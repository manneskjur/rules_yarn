## Why

`yarn_production_archive` laid the dependencies out beside its output, at `<name>.tar.gz.work`. A remote worker may limit how many files an action writes there. A consumer's archive of about 191,000 files failed on Buildbarn with "File count quota reached", where the limit was 65,536 for each action (`maximumFilePoolFileCount`). Before `eb253bc` the driver used the action's temporary directory, and the consumer's archives were built on the same workers. That commit gives no reason for the move but a comment, "on the disk Bazel gave the action".

The same consumer compared an archive of 50,162 entries built before and after that commit. The names were the same, and two `.bin` links had become hard links to two others with the same target. bsdtar takes two files, or two links, with one inode number for one. The consumer's evidence fits a worker's file system giving one number to two links that are alike, so the archive's bytes would depend on where it was built.

## What Changes

- The dependencies are laid out in the action's temporary directory, `TMPDIR` or `/tmp`, and removed from there. Only the archive is written to the output tree.
- Each entry is recorded with a link count of one, so that no archive holds a hard link.

## Rejected

- **A directory as the output, in place of an archive.** Every file would be an output of its own, stored and fetched by its own digest, and the same limit applies to it.

## Not in this change: an archive written without laying the files out

Yarn's linker writes every file of every package to disk, bsdtar reads each back, and they are deleted. The files are already in the cache archives the action takes, so the driver could write the archive straight from those, by the locations Yarn gives. This was measured on 2026-12-24, and is not planned until what the action reads is dealt with.

The archive measured is a consumer's, of 213,748 entries, with that consumer's inputs and the driver of `ac5d650`. It ran in a Linux x86-64 container, emulated on an Apple silicon Mac, held to 2 CPUs and 6 GiB as that consumer's worker holds the action, with the temporary directory on ext4. One run:

| Phase | Time |
| --- | --- |
| Yarn resolves and fetches | 2 s |
| Yarn lays out and writes the files | 21 s |
| The driver lists the tree | 2.5 s |
| bsdtar reads the files, compresses and writes | 10.5 s |
| The driver deletes the tree | 2.7 s |
| The whole action | 39 s |

- **Time it would save, estimated:** about 25 of the 39 s. What remains is a second `yarn workspaces focus` over the finished tree, 4.4 s, which stands for the layout without the writes, and the whole of bsdtar's phase.
- **Bytes it would save:** 1.16 GB in 191,153 files and 22,386 directories, no longer written, read back and deleted. The 1.15 GB of cache archives the action reads and the 321 MB it writes stay the same.
- **On the consumer's worker** the same archive executed for 509 s: 304 s waiting for its inputs, which the worker serves over FUSE, and 205 s otherwise, with 236 s of CPU time against 46 s here. Its processor is a slower one. If each phase is slower there by the same factor, this would save about 130 of the 205 s. It would not by itself shorten the wait: Yarn read nearly every cache archive it used three times over, and only the last of those would change. `read-cache-archives-once` has each read once.
- **What it would cost:** Yarn's bundle does not export the function that computes the layout, so the ruleset would have a layout of its own, or intercept Yarn's writes, and would have to prove either gives Yarn's entries.
- **What it might also allow:** with no temporary tree, a worker's limit on files would not apply. Not tested.

## Impact

`yarn/private/install/offline_production.js` and its test. An archive of a tree without shared inodes has the same bytes as before.

## Known limits

- The temporary directory needs room for the whole tree. One in memory, or a small one, can fill up where the disk of the output tree would not.
- A Buildbarn worker can keep the temporary directory in the build directory (`set_tmpdir_environment_variable` and `symlink_temporary_directories` in [`bb_runner.proto`](https://github.com/buildbarn/bb-remote-execution/blob/1ff820109851fb37e821fc8a8d9d38a3779293c4/pkg/proto/configuration/bb_runner/bb_runner.proto)). Its limit on files then applies as before: the archive needs a worker whose temporary directory is elsewhere, as the consumer's is, or a higher limit.
- An action that is killed leaves its files in the temporary directory, unless a sandbox or the worker clears it: Node.js runs no cleanup while it waits for Yarn.
