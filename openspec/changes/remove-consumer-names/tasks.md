## 1. Names

- [x] 1.1 Change records reworded. Verified by a search for the consumer's name, scope, tracker and issue numbers, which finds none outside `openwiki/`, and by a comparison of the numbers in each file before and after.
- [x] 1.2 Backstage's plugin described as a published third-party plugin, its fixtures renamed. Verified by `install_plugins_test`.
- [x] 1.3 A verdict for every name kept (`design.md`).

## 2. Documentation

- [x] 2.1 "Differences from upstream" and the missing upgrade steps. Verified against upstream's `main` at `ee52fe7`: its README's sections and its `yarn.install` attributes.
- [x] 2.2 `fetch-tarballs-per-package` recorded as shelved, with one line in `lay-out-from-the-lockfile`. Verified by `openspec validate --all --strict`.

## 3. Before commit

- [x] 3.1 The four roots, the integration tests and pre-commit pass, and the wiki is regenerated.
  - 2026-12-25, macOS arm64: the roots pass, one test of `e2e/install` skipped because its native module is built only on Linux; all 34 integration tests pass.
