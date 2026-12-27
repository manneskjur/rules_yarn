## 1. Tests, failing first

- [ ] 1.1 `production_archive_test`: hidden, for no declared platform; both optional and a development dependency, with `manifests`; patched; optional alone. The first failed with YN0056 before the fix (2026-12-27).
- [ ] 1.2 `plugin_test`: which left out packages the install's graph names a file of.

## 2. Code and documents

- [ ] 2.1 `cacheGraph` and the driver.
- [ ] 2.2 README.

## 3. Checks

- [x] 3.1 Independent review; findings checked against Yarn's code or a failing test.
  - 2026-12-27, first: Yarn rewrites a manifest before the hook runs, so an entry in both `dependencies` and `optionalDependencies` was missed; a tarball was taken for a name that leads to another package without the optional entry; two known limits were none, patched packages and an override that adds a dependency, which the archive refuses. All fixed, each with a case in `plugin_test` but the last, whose text is gone.
  - Second: a patch that does not apply failed the install, not the archive alone; a tarball was taken for a name `dependenciesMeta` marks as optional. Both fixed, with a case each. Its 1,799 focus runs of 135 random projects missed no file.
  - Third: a patch of a file the package does not have still failed the install. Fixed, with a case that failed first.
  - The coordinating session: the fix for that took every error but three types for a patch that does not apply, so that a full disk became a missing file; and the archive did not say why it had none. Only the two errors of such a patch are taken now, and the archive gives the reason. The cases in `plugin_test` and `production_archive_test` failed first.
- [x] 3.2 Wiki regenerated.
- [ ] 3.3 CI green on Linux, macOS and both other Bazel versions.
