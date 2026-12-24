## 1. The projection

- [x] 1.1 `install_projection_test`, failing first: on the code before (f779b92), 9 of its 15 cases failed, every edit installing the project again and building both archives.
- [x] 1.2 `project_repository.bzl` and `project.js`; the install, the pin target and the archives read the projection.
- [x] 1.3 `manifest_fields`, and README: "What installs again".
- [x] 1.4 `e2e/install`: an archive given a manifest whose `scripts` differ.
- [x] 1.5 Independent review; findings checked against a failing test.
  - 2026-12-24: an archive given a manifest for a workspace whose `package.json` is in `plugin_inputs` failed, the one projected and the other whole; a case failed and passes. No test had a plugin read a field; one now does, in the install, the pin target and the archives. The pin target could not stage a read-only `package.json`, and an empty one, which Yarn takes, stopped the fetch; unit tests cover both.
- [x] 1.6 Full gate: the four roots and all 27 integration tests on macOS (2026-12-24).

## 2. Whole manifests for a project's plugins

- [x] 2.1 `project_manifests`: `install_projection_test` cases of a plugin that finds a field by default and one it does not name with the projection; `extensions_tests` for `manifest_fields` alone.
- [x] 2.2 `plugin_test`: the fields the pinned Yarn reads are those kept and those listed as dropped.
- [ ] 2.3 Independent review and full gate.
