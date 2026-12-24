## Why

A package named for building is built on Linux alone. On any other platform a target that reached it failed when it was built, so `bazel test //...` on a Mac reported it as failed, unless the consumer marked every such target for Linux by hand. One target, `:node_modules`, held every package, so it could not be marked itself: Bazel would have skipped the whole install.

## What Changes

- Each target of an install that reaches a package named for building has a `target_compatible_with` for the platforms the ruleset builds for, Linux on x86_64 and on aarch64. That is a direct dependency's, a scope's, a workspace's and `:node_modules`. The install refuses such a package in a production closure and in the hoisted layout, so those need none. Bazel skips such a target for another platform, and [whatever depends on it](https://bazel.build/versions/9.2.0/extending/platforms#skipping-incompatible-targets), so a consumer writes nothing.
- The actions stay on one target, now internal and `manual`, that is compatible with any platform. The others take their part of it.
- A target for Linux with nowhere registered to run the build still fails with the reason, since the platform is one the module can be built for.

With no package named, the generated targets are as they were.

## Rejected

- **`target_compatible_with` from `supported_architectures`**, or from a package's own `os` and `cpu`. A named package must be compatible with every architecture the install declares, so neither narrows what the ruleset's own toolchains do.
- **A workspace's closure with native packages unbuilt**, `:<workspace>/workspace_unbuilt`, for a run that loads none, such as a lint. A package built and unbuilt needs the same path in one configuration, so the unbuilt one would need a configuration of its own, in which Bazel would extract every package again. To be looked at again once those actions share their results across configurations.

## Impact

`yarn/private/install/repository.bzl` and `node_modules.bzl`, `install_builds_test`, `e2e/install`, README. A consumer's own `target_compatible_with` for Linux still works and can go. Asking by name for a target that reaches a native package, on a platform it is not built for, is an error of analysis now and not a failed action. A target that depends on one and uses only files of other packages from it was built there, and is skipped now; it can depend on those packages' own targets. A target the build runs as a tool is of the execution platform, so on a Mac it is skipped too, whatever `--platforms` names; it failed before.

## Known limits

- No constraint of `@platforms` names a libc, so a target platform with musl is not told from one with glibc.
- A workspace's target holds what the root depends on, as Node.js would find it, so a native package of the root's has every workspace skipped.
