## 1. Tests, failing first

- [x] 1.1 `store_paths_test`, on Bazel 9.2.0 and 8.3.0. The cases for the paths, the self-links and `require-in-the-middle` failed before the change: the hook saw no internal file.
- [x] 1.2 `layout_test`: each package's place, the exception, and a package Yarn puts elsewhere.

## 2. Code and documents

- [x] 2.1 `namePackages` in `layout.js`, and the rule and run plugin that read the places.
- [x] 2.2 README, provider documentation and `layout_version`.

## 3. Checks

- [x] 3.1 Review by a reader without the implementation's history. It found no wrong link. Fixed: a package's files were read through Yarn's self-link, which `verify_links = False` does not promise; what `require-in-the-middle` did before was misstated; the run plugin's lookup of a package that stays at `<key>/package` had no test; the exception was described too narrowly; three wordings and one stricter assertion.
- [x] 3.2 Wiki regenerated.
- [ ] 3.3 CI green.
