## Why

`node-gyp` runs GNU make. The ruleset took it from the `make` module, which builds it from source with `rules_cc_autoconf`. In a project of 3,200 packages that was about 8,500 of the 26,467 actions of an install that names one package for building. Every `make` module of the Bazel Central Registry looked at does the same.

## What Changes

- The toolchain that says where a native module is built, `yarn_native_build_toolchain`, also carries the GNU make. The ruleset's two, for Linux with glibc on x86_64 and aarch64, take conda-forge's build of GNU make 4.4.1, pinned by SHA-256.
- **BREAKING** for a module that relied on this one to bring it in: `bazel_dep(name = "make")` is gone, and `rules_cc_autoconf` with it.
- `yarn_native_build_toolchain` is public, in `yarn/defs.bzl`, and so are its toolchain type and a constraint for the C library, in `yarn/native`. A consumer can register a toolchain with another make, one built from source included.
- An execution platform that says it is of musl is not taken for the pinned make, and what needs a build fails with the reason. node-gyp runs the toolchain's make, which is also ahead of the host's on `PATH`.
- Where no C/C++ toolchain builds for the target platform, only what needs a built package fails, and no longer every target of the install: make was what needed one.

## Rejected

- **The PyPI package `gnumake`.** It has musl builds too, and needs no rule to unpack it, but has one release by a small maintainer.
- **`rules_foreign_cc`.** It builds make from source, or takes the host's.
- **To detect musl.** No constraint of `@platforms` names a C library, and Bazel resolves a toolchain before anything runs. So a platform has to say so, with `@parkrevil_rules_yarn//yarn/native:musl`; one that does not counts as of glibc. What needs a built package then fails when the build runs, for want of a Node.js or a make that starts, and the error names musl as the likely cause, and the constraint. `build.sh`, checked in and not generated, starts Node.js to say so, since `build.js` cannot where Node.js does not start. The constraint is not on Node.js's toolchain, which is `rules_nodejs`'s. The install's other actions, which every install has, are as they were: on executors that all have musl and no Node.js for it, one of them fails first, in the system's words.

## Impact

`MODULE.bazel` and the locks, `yarn/native/`, `yarn/private/native/`, `yarn/defs.bzl`, `node_modules.bzl` and `build.js`, the integration tests' list of downloads, README. Each package named for building is built once more after the upgrade.
