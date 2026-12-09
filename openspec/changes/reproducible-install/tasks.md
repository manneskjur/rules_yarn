## 1. Plan

- [ ] 1.1 A reviewer without this conversation reviews this design before code; each finding is checked against Bazel source, documentation or a failing test and recorded here.
- [ ] 1.2 Audit every `repository_ctx.watch`, `watch_tree`, `path`, `read`, `getenv`, `os` and `execute` in `repository.bzl` and `extensions.bzl`, and every environment and filesystem read in `driver.js`, `state.js`, `conditions.js` and `pin.cjs`; record for each whether it reaches the tree and which key covers it.

## 2. Tests first

- [ ] 2.1 `tests/integration/install_reproducible_test.sh`: two project paths, two output bases, contents cache disabled; byte-identical trees and the absolute-path scan. Seen red on today's code for the 12 entries the spike found.
- [ ] 2.2 Same test: a fresh output base with the repository cache warm does not run Yarn; `@npm//:packages/a/production` with a shared disk cache executes no action. Seen red (Yarn runs).
- [ ] 2.3 Implicit architectures (none, a missing key, `current`) and a failed install write no contents-cache candidate.
- [ ] 2.4 A `host` attribute disagreeing with the host is refused.

## 3. Implementation

- [ ] 3.1 `extensions.bzl`: pass `host`; `os_dependent` and `arch_dependent`.
- [ ] 3.2 `repository.bzl`: copy staged files and `node_modules.bzl`; watch Node.js, bsdtar and every program explicitly; delete the driver's configuration and intermediate files; reserved names after deletion; `repo_metadata(reproducible = True)` under the stated condition; check `host`.
- [ ] 3.3 `pin.cjs` and the generated pin target: programs, Yarn bundle, js-yaml and configuration through runfiles.
- [ ] 3.4 `driver.js`: placeholders for working paths in error text.

## 4. Verify and document

- [ ] 4.1 Acceptance measurement, four cases, on e2e and (after manneskjur/oja#4338) Backstage; record the times in design.md.
- [ ] 4.2 Both Bazel versions (8.3.0, 9.2.0) for 2.1-2.4.
- [ ] 4.3 README: when an install is reproducible and how to opt in; "Architectures" default unchanged.
