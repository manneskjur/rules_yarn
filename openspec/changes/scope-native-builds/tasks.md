## 1. Skipping

- [x] 1.1 `install_builds_test`: a wildcard over one target for each kind the install can have that reaches one, for macOS and for Linux on riscv64; failing first, nothing skipped.
- [x] 1.2 The same with a native package of one workspace alone.
- [x] 1.3 The install marks what reaches a named package.

## 2. Record

- [x] 2.1 README, `e2e/install` without its own `target_compatible_with`, this change's spec.
- [x] 2.2 Independent review; findings checked against a failing test.
  - 2026-12-24: no target was marked wrongly or missed. No test covered a scope's; it has one now, which fails without the mark. Store, production and hoisted targets had marks that could never apply; removed. Two effects on a consumer were not said: the proposal says them.
  - 2026-12-24: a second review found nothing wrong. `install_builds_test` now has a package given a native one as its peer, whose target fails to be skipped when the mark leaves peers out; and the README says what a build that leaves the target platform at a macOS host skips.
- [x] 2.3 Wiki.
- [x] 2.4 Full gate.
