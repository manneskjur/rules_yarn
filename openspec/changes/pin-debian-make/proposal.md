## Why

A native build's `make` was the `make` module, GNU Make 4.4.1 as a `cc_binary`. So the first native build of a machine, and each change of the C/C++ toolchain, compiled Make first, with the consumer's toolchain and flags, though what it is matters to nothing it builds. The module was also a dependency of every consumer, native packages or none.

## What Changes

- `make` is the program in Debian 12's `make` 4.3-4.1, for x86-64 and arm64, pinned by the SHA-256 Debian publishes and fetched from snapshot.debian.org, which keeps every version, only when a native package is built.
- The `make` module is no longer a dependency.

## Impact

`MODULE.bazel` and the three locks, `yarn/private/install/BUILD.bazel` and `node_modules.bzl`; `//tests/install:make_test`. The program is dynamically linked and needs glibc 2.27, where the Node.js it runs beside needs 2.28, so no execution platform is lost. node-gyp is given it as before, through `MAKE`. A module built before is built again, since its action's inputs change.
