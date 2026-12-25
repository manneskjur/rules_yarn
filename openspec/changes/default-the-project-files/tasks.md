## 1. Tests first

- [x] 1.1 `install_defaults_test`, on Bazel 9.2.0 and 8.3.0. Seen to fail before the code: `//:archive: missing value for mandatory attribute 'yarn'`.
- [x] 1.2 A case of `declarations_test` with an empty glob.
- [x] 1.3 `check_test` holds the plan to report each patch file, and none of Yarn's built-in ones.

## 2. Code

- [x] 2.1 Defaults, their refusals and their watches (`extensions.bzl`, `stage.bzl`), in the install and the pin target alike.
- [x] 2.2 Patches from the plan; `patches` removed.
- [x] 2.3 The archive's Yarn from the install; `yarn` removed; `:production_inputs` always there.
- [x] 2.4 `yarn_declarations` refuses a target without sources.

## 3. Documentation

- [x] 3.1 The README's usage, attribute tables and upgrade steps.

## 4. Before commit

- [x] 4.1 The four roots, the integration tests and pre-commit pass, and the wiki is regenerated.
  - 2026-12-25, macOS arm64: the roots pass, one test of `e2e/install` skipped because its native module is built only on Linux; all 34 integration tests pass.
