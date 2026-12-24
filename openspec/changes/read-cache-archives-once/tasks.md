## 1. One read

- [x] 1.1 `offline_production_test`: every open of a cache file the action was given, by the driver and by Yarn, counted; failing first, each file opened two or three times.
- [x] 1.2 The driver copies the files.

## 2. Only the files needed

- [x] 2.1 `production_archive_test`: a development dependency and another workspace's packages among the project's, archives with and without each.
- [x] 2.2 The install's plugin reports the graph; the rule selects from it.
- [x] 2.3 A consumer's two archives, with the driver before and after: the same SHA-256.

## 3. Record

- [x] 3.1 README and this change's spec.
- [x] 3.2 Independent review; findings checked against a failing test.
  - 2026-12-24: an archive lacked the cache file of a dependency whose name is a development one's too, with another range, and of one `packageExtensions` gives a workspace, the archive's own or another. `production_archive_test` has each, and failed. The count of opens left out the driver's own but for copies. "Three times" was wrong of a package only some platforms use.
  - 2026-12-24, again: an archive lacked the dependencies of a workspace that `resolutions` replace with another package, and the install failed on a dependency that a development one hides, where Yarn or a plugin refuses its range. `production_archive_test` has both, and failed with each. `install_plugins_test` has a plugin's refused request for such a dependency, and its lookup of one in the registry, and failed with each.
  - 2026-12-24, a third: any error on a hidden dependency was taken for a refusal, and nothing said what was left out until an archive failed for its cache file; a package without a cache file was taken for a directory. `plugin_test` and `production_archive_test` have these, and failed; `refused_dependencies_test` has which archives need what was refused. The first fix failed the install on a range no resolver takes and on a plugin's own error for a refused request, and wrote the loopback registry's port into the generated files; `plugin_test` and `install_plugins_test` have those.
- [x] 3.3 Wiki.
- [x] 3.4 Full gate.
