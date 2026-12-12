## 1. Plan

- [x] 1.1 The design agreed with the consumer (Oja's Backstage bundle and Jest actions, 2026-12-13): an opt-in `hoisted` attribute; a full `yarn install` with the `node-modules` linker in the install repository, not a focus; `production.js`'s derivation generalised, not forked; built packages allowed as the install's build, refused with several instances; one directory artifact assembled by one action, copying, never linking; `YarnHoistedInfo` with `tree` as one `File`; the platform checks and linker refusals shared with `production`; reproducible across clean fetches and hosts.
- [x] 1.2 Spike, before code: whether a full install with the `node-modules` linker on the staged manifests links a workspace's `bin` (design.md, Evidence). It does not, unless the bin's file exists, so `hoisted` refuses workspace bins.
- [ ] 1.3 A reviewer without this conversation reviews the change; each finding is checked against documentation, source or a failing test and recorded here. (The parent session.)

## 2. Tests first

- [x] 2.1 `tests/install/hoisted_test.js`: the derivation of a whole project's tree (dev dependencies, links between locations in the tree, links into workspaces as data, a link through a `link:` location), a built package allowed and mapped to its one store directory, a built package with two instances refused, a built package still compared with the unbuilt store directory, the emptied root `node_modules` refusal, the kind required; `hoistedRefusals` (no architectures, a key missing, several values, `[]`, `current`, each linker setting, `installConfig`, a workspace `bin`, nothing without `hoisted`); the assembler (paths, nesting, modes, links, deterministic listing, a link leaving the tree, an executable no package holds).
- [x] 2.2 `tests/integration/hoisted_test.sh` in `integration_tests`: the ground truth is the pinned Yarn's own `yarn install` with the `node-modules` linker on a fresh copy of the project; the tree plus the links given as data must be exactly its files and links, and the executables its execute bits. Then the scenarios: one input, dev dependencies, links into workspaces, a dev dependency's bin, the hoisting conflict, one location for two peer sets, the named platform, the staged tree requiring undeclared hoisted packages and running a `.bin` entry, the listing equal to the tree on disk, two clean fetches with a byte-identical listing, a built package with two instances refused, a built package built (Linux) or refused by the install's Linux check (elsewhere), the refusals, and no target without `hoisted`.

## 3. Implementation

- [x] 3.1 `production.js`: `deriveTree(kind)` with `deriveProduction` and `deriveHoisted`; `architectureRefusals` and `linkerRefusals` shared by `productionRefusals` and `hoistedRefusals`.
- [x] 3.2 `driver.js`: workspace manifests read when `hoisted`; `hoistedRefusals` before any Yarn run; the hoisted Yarn run after the production focuses, with refused registry requests an error; `hoistedLayout` and `hoisted.json`.
- [x] 3.3 `repository.bzl` and `extensions.bzl`: the `hoisted` attribute; `:hoisted` (or its error target) and its store targets in the generated `BUILD` file; `hoisted.json` read and deleted.
- [x] 3.4 `node_modules.bzl`: `yarn_hoisted`, one action running `hoisted.js` with the Node.js toolchain; `YarnHoistedInfo` in `yarn/providers.bzl`.
- [x] 3.5 README ("Hoisted tree", the attribute table) and the `hoisted` attribute's doc.

## 4. Verification

- [x] 4.1 `bazel test //tests/install:hoisted_test //tests/install:production_test //tests/install:driver_test //tests/docs:docs_test` on macOS arm64.
  - 2026-12-13: all pass (hoisted_test 14 of 14). Each guard seen red by reverting it alone: built packages refused in a hoisted tree (three cases red), the instance check, `single` for `hoisted`, every link in the tree, the link through a link location, the workspace `bin` refusal.
- [x] 4.2 `bazel test //tests/integration:hoisted_test` on macOS arm64.
  - 2026-12-13: 22 of 22 cases. The tree's files in the output base are 0555 (design.md, "Modes are data as well"); the fixture's listing SHA-256 is `f471d6a765ff473e82944a16d149414ba830822e5f0ed9637ddb8e0b1577d280`. The built-package case ran its macOS branch (the install's Linux refusal); its Linux branch has not run.
- [ ] 4.3 `bazel test //tests/integration:hoisted_test` on Linux x86-64, where its built-package case builds `native` with the registered `llvm` toolchain. (The parent session; not run here.)
- [x] 4.6 The independent review's findings (2026-12-13), each fixed and its guard seen red by reverting it alone: every file 0755 (the "One mode" unit case red with the chmod removed); the listing a walk of the tree on disk (the listing unit case red with the execute bit not read from disk); stray files in `node_modules`, scope and `.bin` directories refused (the new `production_test.js` case red with the refusal removed); the umask 027 claim dropped, since it could not fail.
- [ ] 4.4 The cross-host comparison of design.md, "Reproducible across hosts": the listing's SHA-256 from a macOS host fetching for Linux and from a Linux host, on the consumer's project. (The parent session.)
- [ ] 4.5 The full gate (`AGENTS.md`, "Before commit"). (The parent session.)
