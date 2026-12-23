## 1. Make

- [x] 1.1 The package's URL and digest: `https://snapshot.debian.org/mr/binary/make/4.3-4.1/binfiles?fileinfo=1` gives the first archive holding it, and the files there have the SHA-256 on `https://packages.debian.org/bookworm/{amd64,arm64}/make/download` (2026-12-23).
- [ ] 1.2 `//tests/install:make_test` (its script passed in Debian 12 containers of both CPUs, 2026-12-23), and `e2e/install`'s native package, on Linux in CI.
- [x] 1.3 Independent review; findings checked against a failing test.
  - 2026-12-23: two findings, fixed. The README still listed the module; and nothing held a native build to this make, which `install_builds_test` now does on Linux.
