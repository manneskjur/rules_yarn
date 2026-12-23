## Why

An install that names packages for building failed as Bazel analysed it on any platform but Linux. One target has every package of the install, and each dependency's target and each workspace's is a part of it. So on a Mac one named package failed every target of the install, a lint of a workspace that reaches no native module among them.

## What Changes

- On a platform that is not Linux, a package named for building has an action that fails, saying so and naming the package. A target that holds the package fails when it is built, with the same reason as before. The others build.

An analysis failure is the better one where it tells a user of a mistake before any work. Here there is no mistake to tell of: the same `build` is right on Linux, and which targets need it is not known to the rule that would fail. The cost is that `bazel build --nobuild` no longer finds it, and that `bazel test //...` on a Mac reports what needs a native module as failed to build.

## Impact

`yarn/private/install/node_modules.bzl`, `install_builds_test`, README. Nothing changes on Linux. This does not skip a target that cannot be built, which needs a target of its own for each native package.
