## Why

`yarn_production_archive` laid the dependencies out beside its output, at `<name>.tar.gz.work`. A remote worker may limit how many files an action writes there. A consumer's archive of about 191,000 files failed on Buildbarn with "File count quota reached", where the limit was 65,536 for each action (`maximumFilePoolFileCount`). Before `eb253bc` the driver used the action's temporary directory, and the consumer's archives were built on the same workers. That commit gives no reason for the move but a comment, "on the disk Bazel gave the action".

The same consumer compared an archive of 50,162 entries built before and after that commit. The names were the same, and two `.bin` links had become hard links to two others with the same target. bsdtar takes two files, or two links, with one inode number for one. The consumer's evidence fits a worker's file system giving one number to two links that are alike, so the archive's bytes would depend on where it was built.

## What Changes

- The dependencies are laid out in the action's temporary directory, `TMPDIR` or `/tmp`, and removed from there. Only the archive is written to the output tree.
- Each entry is recorded with a link count of one, so that no archive holds a hard link.

## Rejected

- **A directory as the output, in place of an archive.** Every file would be an output of its own, stored and fetched by its own digest, and the same limit applies to it.

## Not in this change: an archive written without laying the files out

Yarn's linker writes every file of every package to disk, bsdtar reads each back, and they are deleted. The files are already in the cache archives the action takes. Yarn could lay out stand-ins that hold each package's `package.json` and commands alone, and the driver write the archive straight from the cache archives, by the locations Yarn records. That needs a reader of those archives and a proof that the entries are Yarn's own, so it is a change to plan by itself.

## Impact

`yarn/private/install/offline_production.js` and its test. An archive of a tree without shared inodes has the same bytes as before.

## Known limits

- The temporary directory needs room for the whole tree. One in memory, or a small one, can fill up where the disk of the output tree would not.
- A Buildbarn worker can keep the temporary directory in the build directory (`set_tmpdir_environment_variable` and `symlink_temporary_directories` in [`bb_runner.proto`](https://github.com/buildbarn/bb-remote-execution/blob/1ff820109851fb37e821fc8a8d9d38a3779293c4/pkg/proto/configuration/bb_runner/bb_runner.proto)). Its limit on files then applies as before: the archive needs a worker whose temporary directory is elsewhere, as the consumer's is, or a higher limit.
- An action that is killed leaves its files in the temporary directory, unless a sandbox or the worker clears it: Node.js runs no cleanup while it waits for Yarn.
