## 1. Plan

- [ ] 1.1 A reviewer without this conversation reviews the plan before code; each finding is checked against documentation or a failing test and recorded here.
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

- [ ] 2.1 Refusals (unit, on the check that runs before installing): a name matching no installed package; a package without `binding.gyp`; one whose entry has no `node-gyp` dependency. Verified red.
- [ ] 2.2 Nothing named (integration, any platform): with `build` absent the installed tree, by `cquery --output=files` and digests, is the same as on `main`, and resolving it needs no C/C++ or Python toolchain (a consumer with none registered builds `:node_modules`). Verified red against a stub that always declares the build exec group as mandatory.
- [ ] 2.3 `e2e/install` (Linux): `better-sqlite3` named; a test opens `:memory:`, runs `select sqlite_version()`; the store directory holds `build/Release/better_sqlite3.node` and no `.o`, `Makefile` or `config.gypi`; `aquery` shows the build action runs node-gyp's `bin/node-gyp.js rebuild` and carries `block-network`. Verified red: without the build the require fails for the missing module.
- [ ] 2.4 Reproducible module: the module's digest from two output bases is the same. Verified red without the prefix map, or the reason it already holds recorded.

## 3. Implementation

- [ ] 3.1 `extensions.bzl`: `build` on `yarn.install`, documented; `repository.bzl` passes it, the refusals, the internal path of each named package's unbuilt directory, and the build attributes to the generated `BUILD`.
- [ ] 3.2 `node_modules.bzl`: the `build` exec group, optional toolchains, `make` attribute; one build action per named store package; `build.js`, the action's driver (scratch copy, `node_modules` links, node-gyp invocation, pruning).
- [ ] 3.3 README: `build`, what runs and what does not, the toolchains a consumer registers, the known limits; `yarn/providers.bzl` unchanged unless a field changes.

## 4. Gate

- [ ] 4.1 Every root builds and tests, `tests/bcr` included; the integration tests pass; Bazel 8.3.0 for `e2e/smoke` and `e2e/install`; pre-commit; `openspec validate --all --strict`; the Linux e2e in OrbStack and in CI.
- [ ] 4.2 The wiki is regenerated and the staleness gate passes.
- [ ] 4.3 A reviewer without this conversation reviews the change; each finding checked and recorded.
