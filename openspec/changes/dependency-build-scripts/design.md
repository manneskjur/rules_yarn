## Context

Every package is laid out by Yarn's pnpm linker with build scripts off, then turned into one directory artifact per store package, extracted from its pinned tarball or unpacked from Yarn's tree (`node_modules.bzl`, `yarn_node_modules`). Nothing is compiled. A package whose module is compiled at install time is therefore present without it.

## Evidence

**What needs compiling.** On a 46-workspace Backstage project (Yarn 4.18.0), sixteen installed packages declare `preinstall`, `install` or `postinstall`, or ship a `binding.gyp`. Only `better-sqlite3` 12.11.1 (`install: prebuild-install || node-gyp rebuild --release`) needs its build to work: `@backstage/backend-test-utils` depends on it. `tree-sitter` 0.21.1 and 0.22.4 and `@tree-sitter-grammars/tree-sitter-yaml` ship `prebuilds/<platform>/`, loaded by `node-gyp-build`; `@parcel/watcher` has one package per platform; `esbuild`, `@swc/core` and `protobufjs` only check what is installed; `@scarf/scarf` reports telemetry and `core-js` prints a banner; `keytar` is reached only by `backstage-cli`'s authentication commands and `cpu-features` is ssh2's optional acceleration. (Listing of the installed tree's `package.json` scripts, and `yarn why`, 2026-12-09.)

**node-gyp is already locked.** Yarn 4.18.0 adds `node-gyp: "npm:latest"` to the dependencies of every package that ships gyp files: in that project's lockfile, `better-sqlite3`, `cpu-features`, `keytar`, `nan`, `node-addon-api`, `tree-sitter` and nine others carry it, resolved to `node-gyp@npm:13.0.2`. A named package's own `node_modules/node-gyp` is therefore the pinned node-gyp to run; no other pin is needed.

**How node-gyp 13.0.2 finds its tools** (source at tag `v13.0.2`):
- Python: `NODE_GYP_FORCE_PYTHON`, else `--python`, else `PYTHON`, else `python3` and `python` on `PATH` (`lib/find-python.js`); gyp-next 0.22.2 requires Python 3.9 or later (`gyp/pyproject.toml`).
- make: `--make`, else `MAKE`, else `make` (`lib/build.js`), run as `make BUILDTYPE=Release -C build`.
- Compiler, linker and archiver: `CC`, `CXX`, `LINK`, `AR`, written into the Makefile at configure time; unset, they fall back to make's built-ins, which are the host's `cc` and `ar` (`gyp/pylib/gyp/generator/make.py`). Setting any `*_target` or `*_host` variable turns on cross-compiling and its host defaults (`gyp/pylib/gyp/common.py`, `CrossCompileRequested`), so only the plain names are set. Flags: `CFLAGS`, `CXXFLAGS`, `LDFLAGS`, read at make time.
- Headers: with `--nodedir`, nothing is downloaded; it reads `<nodedir>/include/node/common.gypi` and `config.gypi` (`lib/configure.js`, `lib/create-config-gypi.js`). The official `node-v24.21.0-linux-x64.tar.xz` holds both, and rules_nodejs 6.7.5 extracts it under `<repository>/bin/nodejs` (`nodejs/repositories.bzl`), so that directory is the node dir. Its files reach an action through the toolchain's `npm_sources`, a glob of `bin/nodejs/**`; the toolchain's optional `headers` is a `cc_library` whose `hdrs` drop the `.gypi` files (spike).
- Stray configuration: every `npm_config_*` variable becomes an option (`lib/node-gyp.js`), so the action's environment is set in full, not inherited.

**Hermetic tools on the Bazel Central Registry** (2026-12-09):
- Python: `rules_python` 2.5.2. A rule in the exec configuration takes `@rules_python//python:exec_tools_toolchain_type`, whose `exec_tools.exec_runtime` is a `PyRuntimeInfo`; its `interpreter_files_to_run` is the documented way to run the interpreter in an action (`python/private/py_exec_tools_info.bzl`, `py_runtime_info.bzl` at 2.5.2), but it is `None` for rules_python's default hermetic runtime, so its `interpreter` and `files` are used (spike).
- make: the `make` module 4.4.1.bcr.3, GNU make 4.4.1 as `cc_binary(name = "make")`, tested on Bazel 7, 8 and 9. It is built with the registered C toolchain. `rules_foreign_cc` 0.17.0 wraps the same module but brings CMake, Meson and Ninja with it; it is not needed.
- C/C++: the consumer's registered toolchain, read through `rules_cc` (`find_cc_toolchain`, `cc_common.configure_features`, `get_tool_for_action`, `get_memory_inefficient_command_line`, `get_environment_variables`; `cc/find_cc_toolchain.bzl`, `cc/action_names.bzl` at rules_cc 0.2.29). Bazel 9 moved the C++ rules out of Bazel, so `rules_cc` is a `bazel_dep` (Bazel 9.0.0 release notes). For the tests, the `llvm` module 0.8.27 (hermeticbuild/hermetic-llvm) gives a toolchain that needs no sysroot and selects glibc by platform; its registry presubmit runs Linux only on Bazel 8, 9 and rolling, and notes macOS awaits SDK discovery.

**Prior art.** aspect `rules_js` 3.6.1 runs lifecycle hooks with `no-sandbox` by default and supplies no Python, make or compiler (`npm/private/npm_import.bzl`, `docs/pnpm.md`). No ruleset found runs node-gyp hermetically.

## Goals / Non-Goals

**Goals:**
- A named package's native module is built in a sandboxed, network-blocked action from pinned tools, and loads at run time.
- Nothing else changes: unnamed packages, and installs with `build` empty, need no new toolchain and produce the same artifacts.
- What cannot be built is refused before installing, naming it.

**Non-Goals:**
- Running install scripts. A script can do anything; better-sqlite3's first reaches the network. Only `node-gyp rebuild` runs.
- Prebuilt-module downloaders (`prebuild-install`, `node-pre-gyp`): their downloads are exactly what the install refuses.
- Windows, which the ruleset does not support.

## Decisions

**The consumer names the packages to build.** `yarn.install(build = ["better-sqlite3"])`, a list of package names; every installed version of a name is built. Yarn's own switch is `dependenciesMeta.<name>.built`, which this ruleset already ignores, so that scripts never run from a project's configuration alone ("No dependency builds"); the decision stays the consumer's, in `MODULE.bazel`, like pnpm's `onlyBuiltDependencies`. Before installing, the install refuses, naming the entry, a name that resolves to no installed package, a package without `binding.gyp`, and a package whose lockfile entry has no `node-gyp` dependency.

**The build is node-gyp, not the install script.** The action runs the package's own `node_modules/node-gyp` (`bin/node-gyp.js`) with the Node.js toolchain: `rebuild --release --nodedir=<toolchain>/bin/nodejs --devdir=<scratch> --python=<interpreter>`, with `MAKE`, `CC`, `CXX`, `LINK` and `AR` from the toolchains, each compiler and linker variable holding the toolchain's flags after the tool so that the package's own flags, which gyp places after them, win (a toolchain's default `-std=c++17` otherwise overrides better-sqlite3's `-std=c++20`; spike), `LDFLAGS` holding the toolchain's static C++ runtime (`static_runtime_lib`; without it a libc++ module does not load in Node.js, which links libstdc++; spike), the environment `cc_common` gives the compile and link actions, and nothing else from the environment but a `PATH` holding the toolchain's `node`, `HOME` and `TMPDIR` in the scratch directory. That is what Yarn runs for a package with a `binding.gyp` and no `install` script, and better-sqlite3's fallback. A package whose script does more than node-gyp (`cpu-features` writes `buildcheck.gypi` first) builds without that step; this is a known limit, stated in the README.

**The store directory is the build's output.** For a named package, the extracted or unpacked directory moves to an internal path, and the store directory `node_modules/.store/<slug>/package` is declared by the build action instead. The action copies the package file by file into a scratch directory (a copy keeping the sandbox's links leads gyp back to the store path; spike), gives it a `node_modules` whose entries link to the dependency store directories the package's links lead to (its inputs), runs node-gyp there, and writes the result to the output: the package as Yarn would leave it, with `build/` reduced to the modules it built (`build/Release/*.node`). The object files, `Makefile`, `config.gypi` and `.deps` hold absolute scratch paths and are not what any loader reads (`bindings` and `node-gyp-build` look in `build/Release`). The store package's links, targets and parts are unchanged, so everything that depends on it gets the built package.

**Tools come from toolchains, in one exec group.** `yarn_node_modules` gains an exec group `build` with the Node.js toolchain, the C/C++ toolchain type and `rules_python`'s exec tools type, and `make` as an attribute in that exec group's configuration. The C/C++ and Python toolchains are optional (`config_common.toolchain_type(..., mandatory = False)`), and `make` is set only when `build` is not empty, so a consumer that builds nothing resolves none of them; a named package with no toolchain resolved fails analysis, naming the package and the missing toolchain type. The paths `cc_common` returns are relative to the execution root; the action makes each absolute, because make runs in `build/`.

**Network blocked.** The action carries `block-network`, so a build that tries to download fails rather than succeeding on one machine and not another.

**Reproducible output.** Two builds in different output bases must give the same bytes (a test). The spike's did, with no prefix map: the `llvm` toolchain passes `-ffile-compilation-dir=.` and redacts the date macros. Nothing is added for it; the test catches a toolchain that does not.

## Risks / Trade-offs

- [Known limit] The Makefile's own recipes run `/bin/sh`, `sed` and coreutils from the host, as Bazel's shell actions do. They are part of the base system, not fetched artifacts; they are not replaced.
- [Known limit] On macOS there is no hermetic C/C++ toolchain on the registry (`llvm` 0.8.27 presubmit is Linux only), so a macOS build uses whatever toolchain the consumer registers, typically Xcode's. The tests build natively only on Linux; on macOS they check the refusals and that nothing changes without `build`.
- [Settled by the spike] Node's `common.gypi` and `config.gypi` flags are accepted by clang 23 from the `llvm` module; a libc++ module loads in Node.js once the toolchain's static runtime is linked in.
- [Trade-off] The first build compiles: better-sqlite3 compiles the SQLite amalgamation. It is cached like any action.
