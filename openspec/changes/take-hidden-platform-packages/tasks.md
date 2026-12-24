## 1. The files an archive takes

- [x] 1.1 `production_archive_test`: a workspace whose development dependency hides a package that is optional for all others, one kept through an optional dependency, and one whose optional entry `manifests` leave out, in a workspace it keeps and in one it does not; each failing first with YN0056.
- [x] 1.2 The graph tells optional dependencies apart; the rule takes the file of a required package for every platform.
- [x] 1.3 `plugin_test`: the graph tells optional dependencies apart, and refuses none for its platform.

## 2. Record

- [x] 2.1 README and this change's spec.
- [x] 2.2 Independent review; findings checked against a failing test.
- [x] 2.3 Wiki.
- [x] 2.4 Full gate.
