## 1. Builds

- [x] 1.1 `install_builds_test` cases for a platform that is not Linux, failing first: the dependency that reaches no native package failed in analysis.
- [x] 1.2 The action, and README.
- [x] 1.3 Independent review; findings checked against a failing test.
  - 2026-12-23: one finding, fixed: the requirement of `dependency-build-scripts` that analysis fails still stood, so this change modifies it.
