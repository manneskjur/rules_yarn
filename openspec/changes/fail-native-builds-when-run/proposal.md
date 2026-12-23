## Why

An install that names packages for building failed as Bazel analysed it on any platform but Linux. One target has every package of the install, and each dependency's target and each workspace's is a part of it. So on a Mac one named package failed every target of the install, a lint of a workspace that reaches no native module among them.

## What Changes

- On a platform that is not Linux, a package named for building has an action that fails, saying so and naming the package. A target that holds the package fails when it is built, with the same reason as before. The others build.
- The node-gyp action runs on an execution platform of the target's operating system and CPU, and nowhere else. It ran on whatever platform Bazel chose first: with `--platforms` naming Linux on a Mac, on the Mac, where the compiler refused gyp's flags, naming neither the package nor the cause. A compiler that did not would have given a module for the wrong platform. Where no such platform is registered, the same failing action says so.

An analysis failure is the better one where it tells a user of a mistake before any work. Here there is no mistake to tell of: the same `build` is right on Linux, and which targets need it is not known to the rule that would fail. The cost is that `bazel build --nobuild` no longer finds it, and that `bazel test //...` on a Mac reports what needs a native module as failed to build.

## Impact

`yarn/private/install/node_modules.bzl` and `build.js`, `yarn/private/native/`, `MODULE.bazel`, `install_builds_test`, `builds_test`, README. Nothing changes for a build on Linux for the same CPU. On Linux, a build for another CPU fails, which no test showed to work: node-gyp takes the CPU from the Node.js that runs it.

The platform is held by a toolchain type of the ruleset's own, optional in the action's exec group, which Linux on x86_64 and on aarch64 each satisfy for themselves. `exec_compatible_with` on the group was the other way. It would fail the analysis of every target of the install wherever no Linux executor is registered, which is what this change removes. `MODULE.bazel` registers the toolchains, so a consumer registers none. The C/C++ toolchain is optional in the group too, so that a Mac with none for Linux analyses. A Linux executor that no registered C/C++ toolchain builds for still fails the analysis of the whole install, as before, since GNU make is built for it.

## Planned: a target for each native package

This does not skip a target that cannot be built. `target_compatible_with` does that, on a target, and today one target, `:node_modules`, has every package. The next step is a target for each native package, compatible with the platforms it is built for, so that Bazel skips what reaches it and a consumer writes nothing. It is a change of its own, `scope-native-builds`. Until then a consumer marks its own targets, as the README says.

## Planned: builds for another CPU

node-gyp would build for another CPU with its `--arch`, against the headers and `config.gypi` of a Node.js of the target's CPU, which the action would take beside the one that runs it. That is not in `scope-native-builds`. It needs a change of its own, and a test that loads the module on the other CPU.
