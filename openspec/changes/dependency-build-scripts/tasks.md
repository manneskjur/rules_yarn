## 1. Plan

- [ ] 1.1 A reviewer without this conversation reviews the plan before code; each finding is checked against documentation or a failing test and recorded here.
- [ ] 1.2 Confirm every new pin in each source it resolves from, and record the URLs: `rules_cc`, `rules_python` 2.5.2, `make` 4.4.1.bcr.3, `llvm` 0.8.27 (dev), and `include_headers`-free use of rules_nodejs 6.7.5's `bin/nodejs` directory.
- [ ] 1.3 Spike, before tests: build better-sqlite3 12.11.1 by hand with node-gyp 13.0.2 in an action using the `llvm` toolchain on Linux (OrbStack, arm64), to settle the risks on Node's `common.gypi` flags and the C++ library. Record the run.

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
