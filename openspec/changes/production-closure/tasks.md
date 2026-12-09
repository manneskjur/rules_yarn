## 1. Plan

- [ ] 1.1 A reviewer without this conversation reviews the plan before code; each finding is checked against documentation, source or a failing test and recorded here.
- [x] 1.2 Spikes, before the plan: whether a production closure can be taken from the install, what exclusion means in Yarn, which layout runs the consumer, and whether it survives relocation.
  - 2026-12-10, macOS arm64, Yarn 4.18.0, on a copy of the Backstage project's manifests and lockfile: recorded in the design's Evidence. A subset of the full install is not Yarn's selection; `link:` brings no dependencies, and removing a workspace's dependency fields excludes it through `workspace:`; the pnpm layout does not load 7 of the backend's 104 dependencies, in place or relocated, and the hoisted one loads all 104 in both; both layouts' links are all relative; the hoisted package directories equal the install's store directories.
- [ ] 1.3 Before tests, on Linux x86-64 in Oja (Rj or Oja's session): give rules_img 0.3.28's `image_layer` one directory artifact and one symlink from a production target's provider, and record how it writes them, so the provider's shape is settled before code.

## 2. Tests first

- [ ] 2.1 Integration fixture: a project in the integration consumer with a focused workspace whose closure covers each scenario: a dev dependency on it and on a workspace it depends on, an optional peer satisfied only by a workspace's dev dependency, a `workspace:` edge and a `link:` edge, an excluded workspace reached through `workspace:` with a dependency shared with another workspace, a hoisting conflict, a `bin`, a `postinstall` that writes a file, per-platform optional dependencies, and (Linux) a native package named in `build`. Registry packages are added to the fixture registry.
- [ ] 2.2 `production_test.sh`: the ground truth. Runs the pinned Yarn bundle from `yarn_bundles` itself on a fresh copy of the fixture (the test's own code removes excluded workspaces' dependency fields, sets `nodeLinker: node-modules` and `YARN_ENABLE_SCRIPTS=false`), walks the tree on disk, and compares it with a JSON dump of the target's `YarnProductionInfo` and the files of each artifact. Then copies the target's packages and links into a new directory and requires each workspace's production dependencies from there. Seen red against a stub target that returns the install's whole layout.
- [ ] 2.3 Scenarios one by one, each seen red for its own reason: no dev dependencies, optional peer, workspace and link edges, excluded workspace, hoisting conflict, no lifecycle scripts, built package (Linux), relocated (every link relative), named architectures (Linux x86-64 named on macOS), only the closure built (the store directories in `bazel-bin` after a clean build of the target alone, as `install_targets_test.sh`'s `built_alone` does), and the refusals.
- [ ] 2.4 Unit tests for `production.js`: reading a `.yarn-state.yml` Yarn 4.18.0 wrote (golden from a fixture run, its `readlink`s recorded beside it), mapping locators with virtual prefixes to the install's packages, and the refusals (location whose files differ, package not laid out).

## 3. Implementation

- [ ] 3.1 `extensions.bzl`: `production` on `yarn.install`, a `string_list_dict` from a workspace's directory to the directories it excludes; passed to the install repository. Doc text for each refusal.
- [ ] 3.2 `driver.js`: after the install, per entry, a copy of the staged project with excluded workspaces' dependency fields removed; `yarn workspaces focus <name> --production` with the install's settings, cache and loopback registry, `YARN_NODE_LINKER=node-modules`, `YARN_ENABLE_SCRIPTS=false`, immutable; refusals before Yarn runs.
- [ ] 3.3 `production.js`: locations from `.yarn-state.yml`, links by `readlink`, each location matched to the install's package by locator and its files compared; `production.json` for the repository rule.
- [ ] 3.4 `repository.bzl`: a `yarn_production` target per entry in the generated `BUILD` file, `:<workspace>/production` and `:production`.
- [ ] 3.5 `node_modules.bzl`: `yarn_production`, mapping each location to the install's artifact (built ones from `yarn_node_modules_built`) through the install's private provider; `YarnProductionInfo` in `yarn/providers.bzl`; `DefaultInfo.files` only the held artifacts.
- [ ] 3.6 `e2e/install`: a production target and a test that copies it and requires a dependency, on Bazel 8.3.0.

## 4. Verify and document

- [ ] 4.1 Targeted tests: `//tests/install:…` for `production.js`, `//tests/integration:production_test`, `e2e/install`.
- [ ] 4.2 Qualification on the Backstage project (copy, not the checkout): the backend's production target against the design's spike, a real `focus backend --production` with `nodeLinker: node-modules`: same locations and links; the 104 production dependencies load from a relocated copy. Recorded here with times.
- [ ] 4.3 README (a "Production closures" section, the attribute table), API docs, the known limits from the design, and the wiki regenerated by its tool.
- [ ] 4.4 A reviewer without this conversation reads the change; each finding fixed test-first and recorded here.
