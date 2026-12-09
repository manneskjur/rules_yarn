## Why

No dependency build script runs, so a package whose native module is compiled at install time is installed without it. On a 46-workspace Backstage project (Yarn 4.18.0, 3,077 packages), `better-sqlite3` 12.11.1 has no `build/Release/better_sqlite3.node`, and `@backstage/backend-test-utils`, which uses it for every test database, cannot open one. Its install script is `prebuild-install || node-gyp rebuild --release`: it first downloads a prebuilt module from GitHub, which an install that fetches only pinned artifacts must not do, and then compiles it with node-gyp, Python, make and a C++20 compiler from the host.

Fifteen other packages of that project have install scripts, and none needs to run: tree-sitter and its grammars ship prebuilt modules that `node-gyp-build` loads, `@parcel/watcher` and `esbuild` have platform packages, `@scarf/scarf` reports telemetry, `core-js` prints a banner, and `keytar` and `cpu-features` are optional. So the change is not "run install scripts", but "compile the native modules the consumer names, hermetically".

## What Changes

- `yarn.install` gains `build`, a list of package names. Each named package's store directory is the output of an action that runs `node-gyp rebuild --release` in a copy of the package, with the node-gyp the lockfile gives that package, the Node.js toolchain's headers, Python from `rules_python`, GNU make from the `make` module, and the registered C/C++ toolchain. The action is network-blocked; the package's own install script is not run.
- The store directory keeps the built module (`build/Release/*.node`) and drops the build's intermediates.
- A named package that is not installed, has no `binding.gyp`, or has no `node-gyp` dependency in the lockfile is refused before installing, naming it.
- Packages not named are installed exactly as now; with `build` empty, nothing changes, and no C/C++ or Python toolchain is needed.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `yarn-dependencies`: a new requirement, "Native builds".

## Impact

- `yarn/private/extensions.bzl`, `yarn/private/install/repository.bzl`, `check.js` or the driver (the refusals), `node_modules.bzl` (the build action), a new `yarn/private/install/build.js`.
- New dependencies: `rules_cc`, `rules_python` and `make` as `bazel_dep`s; the hermetic `llvm` module as a dev dependency for the tests.
- `e2e/install` gains `better-sqlite3` and a Linux test that opens a database; README and the provider docs.
