## 1. Plan

- [x] 1.1 A reviewer without this conversation reviews the plan before code; each finding is checked against documentation or a failing test and recorded here.
  - 2026-12-09, a reviewer reading the plan and the pinned sources (no Bazel run). Taken:
    - Blocking: optional toolchains do not keep a consumer that builds nothing free of Python and C/C++, because rules_cc and rules_python register toolchains for every module, and C/C++ auto-configuration fails on a Linux host without gcc. Now two rules; the plain one is unchanged and used when nothing is named, and a test checks no Python runtime or C/C++ configuration is fetched.
    - Blocking: `find_cc_toolchain` reads only the default exec group. The built rule puts its toolchains there.
    - Blocking: paths inside flags and environment values, not only tool paths, are execroot-relative; seen in the spike too. The design states the rewriting rule.
    - Blocking: `PATH` must hold `/usr/bin:/bin` for the Makefile's recipes; `--python` then falls back to the host's `python3`, so `NODE_GYP_FORCE_PYTHON` is used, and an empty tool is refused.
    - Blocking: `interpreter_files_to_run` is `None` for rules_python's runtimes; seen in the spike; `interpreter` and `files` are used.
    - High: `rules_python` 2.5.2 would force a major upgrade; pinned to 1.9.0, the first with `exec_runtime` (checked at the 1.8.0 and 1.9.0 tags); `rules_cc` pinned to 0.2.17, already resolved.
    - High: `block-network` is applied only where the sandbox can; restated as a second line, not the guarantee.
    - High: building a package whose script does more than node-gyp, without that step, is wrong output; such scripts, and `preinstall`/`postinstall`, are refused.
    - High: macOS was claimed untested, and gyp's macOS mode runs Xcode's tools; naming a package now fails off Linux.
    - High: "Install script not run" had no test; a fixture package's `prebuild-install` leaves a mark that must be absent.
    - Medium: the planned `-ffile-prefix-map` mapped the wrong root and better-sqlite3 cannot show it red; dropped, since the spike's module was reproducible without it, and the test guards the toolchain and environment.
    - Medium: undeclared inputs reached through real paths; the action takes the package's whole dependency closure, node-gyp's included, using unbuilt directories so named packages form no cycle.
    - Medium: pruning to `*.node` would break a gyp shared library loaded by `$ORIGIN`; everything in `build/Release` but `obj`, `obj.target` and `.deps` is kept.
    - Medium: `binding.gyp` is not in the lockfile; that check runs in the driver after layout.
    - Medium: `npm_sources` is not a documented headers field; the action requires `common.gypi`, `config.gypi` and `node_api.h` and fails naming the toolchain; the ABI tie is stated.
    - Medium: `yarn.install` takes no `select()`; `e2e/install` gets a second, Linux-only install.
    - Medium: `llvm`'s presubmit is x86-64 with Bazel 8.x+; the e2e runs on arm64 and x86-64 and at the floor, recorded.
    - Low, taken: the "nothing named" test checks the generated rule and fetched repositories instead of comparing with `main`; new scenarios for several versions (one patched), a workspace name, a build failure, the targets holding the built package, and other platforms; the README says changing `build` re-installs; the Yarn behaviour is cited from the pinned bundle.
    - Checked, correct as planned: node-gyp's make lookup, `--nodedir` behaviour, cross-compile switch and Python floor; optional toolchains in exec groups; `make` 4.4.1.bcr.3's target and presubmit; better-sqlite3's script and flags.
- [x] 1.2 Confirm every new pin in each source it resolves from, and record the URLs: `rules_cc`, `rules_python` 2.5.2, `make` 4.4.1.bcr.3, `llvm` 0.8.27 (dev), and `include_headers`-free use of rules_nodejs 6.7.5's `bin/nodejs` directory.
  - 2026-12-09, Bazel Central Registry (`modules/<name>/<version>/source.json` on `main`), each also resolved by the spike's Bazel 9.2.0:
    - `rules_cc` 0.2.29: https://github.com/bazelbuild/rules_cc/releases/download/0.2.29/rules_cc-0.2.29.tar.gz, `sha256-87KHdyi49GDEi9QCTqPAUsztjiqcFzufkHuVEYqj80M=`.
    - `rules_python` 2.5.2: https://github.com/bazel-contrib/rules_python/releases/download/2.5.2/rules_python-2.5.2.tar.gz, `sha256-ROmIsBKHO0fHEPU7/NVh4CP5BBfrKZHaYc+SBeLxb2o=`.
    - `make` 4.4.1.bcr.3: https://mirror.bazel.build/ftp.gnu.org/gnu/make/make-4.4.1.tar.gz, `sha256-3Rb7HWe/q3mnL16DkHNcSePo5wtJRaFasfgd23hlj7M=`; its own deps are `rules_cc_autoconf` 0.32.0, `rules_cc` 0.2.9, `platforms` 1.0.0, `bazel_skylib` 1.8.2, `package_metadata` 0.0.13; `bazel_compatibility >=7.2.1`.
    - `llvm` 0.8.27 (dev only): https://github.com/hermeticbuild/hermetic-llvm/releases/download/v0.8.27/hermetic-llvm-v0.8.27.tar.gz, `sha256-VPPEe1qK73v4ki/CMz1tIh+2EBECpEfJUDXaD1SfFGA=`.
    - The node dir needs no new pin: rules_nodejs 6.7.5's toolchain already carries `bin/nodejs/**` as `npm_sources`.
- [x] 1.3 Spike, before tests: build better-sqlite3 12.11.1 by hand with node-gyp 13.0.2 in an action using the `llvm` toolchain on Linux (OrbStack, arm64), to settle the risks on Node's `common.gypi` flags and the C++ library. Record the run.
  - 2026-12-09, Debian 12 arm64 container (OrbStack), Bazel 9.2.0, processwrapper-sandbox: a prototype rule over this fork's install of `better-sqlite3` 12.11.1 ran its locked node-gyp (13.1.0: `npm:latest` resolves when the lockfile is written, and was 13.1.0 that day) with rules_python 2.5.2's Python 3.14, `make` 4.4.1.bcr.3 built by the `llvm` 0.8.27 toolchain, and clang 23 from that toolchain, under `block-network`. `better_sqlite3.node` and `test_extension.node` were built; the toolchain's Node.js 24.21.0 required the package and `select sqlite_version()` returned 3.53.2. Building again in a second output base gave the same SHA-256 for both modules (`0479e048…`, `18091ee2…`) without any prefix map: the toolchain passes `-ffile-compilation-dir=.` and redacts `__DATE__`/`__TIME__`, and no scratch path reaches the module. What the spike changed in the design:
    - The toolchain's compile and link flags go inside `CC`, `CXX` and `LINK`, not `CFLAGS`/`CXXFLAGS`/`LDFLAGS`: gyp puts the latter after the package's own flags, and the toolchain's default `-std=c++17` then overrode better-sqlite3's `-std=c++20` (20 errors in `v8-local-handle.h`).
    - The environment of every C/C++ action used (compile and link) is passed, with execroot-relative values made absolute: the `llvm` link wrapper needs `LLVM_CLANGXX` and failed to find a relative `clang++` from `build/`.
    - The toolchain's static C++ runtime (`cc_toolchain.static_runtime_lib`) is linked in: without it the module, compiled against libc++, failed to load in Node.js (`undefined symbol: std::__1::basic_string…::append`), since Node.js links libstdc++. better-sqlite3's own `-Wl,--exclude-libs,ALL` keeps those symbols private.
    - The node dir's files come from the Node.js toolchain's `npm_sources` (the repository's `bin/nodejs/**`); the optional `headers` target is a `cc_library` whose `hdrs` drop `common.gypi` and `config.gypi`, which node-gyp then could not find.
    - rules_python's default runtime has no `interpreter_files_to_run` (it was `None`); its `interpreter` and `files` are used.
    - The package is copied file by file: a copy that kept the sandbox's links led gyp to the store path, and it wrote outputs relative to it.

## 2. Tests first

- [ ] 2.1 Refusals before installing (unit, `check_test`): a name matching no installed package; a workspace; a package without a locked `node-gyp`. Verified red.
- [ ] 2.2 Refusals after layout (unit, on the driver's check): no `binding.gyp`; a `preinstall` or `postinstall`; an `install` other than `node-gyp rebuild …` or `prebuild-install || node-gyp rebuild …`. Verified red.
- [ ] 2.3 Nothing named (integration): the generated `BUILD` declares `yarn_node_modules`, and after building `:node_modules` the output base holds no rules_python interpreter repository and no `local_config_cc`. Verified red against a stub that always uses the built rule.
- [ ] 2.4 Plumbing (integration, Linux; the fixture registry serves a stand-in `node-gyp` whose `bin/node-gyp.js` records its arguments and environment, writes `build/Release/<name>.node`, object files, `.deps` and a `Makefile`, and fails for a package that asks it to): install script not run (a fixture `prebuild-install` mark absent; node-gyp ran `rebuild --release` with `NODE_GYP_FORCE_PYTHON` and `--nodedir`); only products kept; every target holds the built package; two versions, one patched, both built; build failure names the package; not Linux (a test target platform) fails naming the package. Each verified red.
- [ ] 2.5 Real build (`e2e/install`, a second install, Linux only): `better-sqlite3` named; a test opens `:memory:` and runs `select sqlite_version()`. Verified red: without the build the require fails for the missing module.
- [ ] 2.6 Reproducible module: the e2e module's digest from two output bases is the same, run on arm64 (OrbStack) and x86-64 (CI) and at Bazel 8.3.0, recorded.

## 3. Implementation

- [ ] 3.1 `MODULE.bazel`: `rules_cc` 0.2.17, `rules_python` 1.9.0, `make` 4.4.1.bcr.3; `llvm` 0.8.27 as a dev dependency; locks updated in every root.
- [ ] 3.2 `extensions.bzl`: `build` on `yarn.install`, documented; `check.js` and the driver: the refusals; `repository.bzl`: the internal path of each named package's unbuilt directory, and the built rule in the generated `BUILD` only when `build` is not empty.
- [ ] 3.3 `node_modules.bzl`: `yarn_node_modules_built`, the same implementation with mandatory Node.js, C/C++ and Python toolchains and `make`; the Linux check; one build action per named store package, with its closure as inputs; `build.js`, the action's driver (node dir check, scratch copy, `node_modules` links, environment, path rewriting, node-gyp run, pruning).
- [ ] 3.4 README: `build`, what runs and what does not, the toolchains a consumer registers, the known limits; `yarn/providers.bzl` unchanged unless a field changes.

## 4. Gate

- [ ] 4.1 Every root builds and tests, `tests/bcr` included; the integration tests pass; Bazel 8.3.0 for `e2e/smoke` and `e2e/install`; pre-commit; `openspec validate --all --strict`; the Linux e2e in OrbStack and in CI.
- [ ] 4.2 The wiki is regenerated and the staleness gate passes.
- [ ] 4.3 A reviewer without this conversation reviews the change; each finding checked and recorded.
