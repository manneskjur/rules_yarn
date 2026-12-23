## 1. Builds

- [x] 1.1 `install_builds_test` cases for a platform that is not Linux, failing first: the dependency that reaches no native package failed in analysis.
- [x] 1.2 The action, and README.
- [x] 1.3 Independent review; findings checked against a failing test.
  - 2026-12-23: one finding, fixed: the requirement of `dependency-build-scripts` that analysis fails still stood, so this change modifies it.
  - 2026-12-24, a second reviewer: node-gyp ran on any execution platform when the target was Linux. An `aquery` case with a macOS platform registered first failed, and passes with the exec group. The README's account of another target platform was wrong, and the failure did not say what to do. Another reviewer: a Linux executor with no C/C++ toolchain fails analysis, which the README and proposal denied and now say; and 8.3.0 now runs `install_builds_test` too.
  - The same day, a third: no test failed without the check for a missing Python or C/C++ toolchain; a case on a Linux executor with no Python toolchain now does. The README says that the choice of platform rests on how Bazel ranks them, which it does not document. A fourth: where a macOS platform registered first has Python and the Linux one does not, the failure did not mention Python; it does now, with a case.
