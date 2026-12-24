## 1. Before the code

- [x] 1.1 Try the zip, the layout and the checks on the consumer's project (design.md, "What was tried first").
- [x] 1.2 Design reviewed by the coordinating session.
  - 2026-12-24: passed, with five points to settle and the zip writer to compare with Yarn's own code. All are in design.md.
- [x] 1.3 Revised design approved.
  - 2026-12-24: passed at d851e3f, with three points and some details, all in design.md since.

## 2. Unpacking

- [x] 2.1 `@yarnpkg/core` pinned beside Yarn, its digest checked against the npm registry; verified by the test that its worker is the one in `yarn.js`.
- [x] 2.2 The corpus, against what the pinned Yarn installs in the test; failing first.
- [x] 2.3 The action: checksum at the entry's own level, tree from the hashed bytes, links and colliding names refused. Verified by the unit cases of design.md, each seen to fail.
- [x] 2.4 A package with no check is refused, by the install and by its action; verified by unit tests.

## 3. The install

- [x] 3.1 Stand-ins and Yarn's copy of the lockfile; verified by the layout test, both ways.
- [x] 3.2 The project's checksums in every lockfile handed on and for every package, with none of a stand-in's left; verified by the run and archive tests and a unit test.
- [x] 3.3 Every real package used with `production`, `hoisted` or a loaded plugin; verified by their present tests and one test of what is downloaded.
- [x] 3.4 The log says which way was taken and why; verified in `install_tarballs_test`.

## 4. Archives

- [x] 4.1 Tarballs in place of cache files, each held to its checksum before Yarn starts; verified by the archive cases of design.md, each seen to fail, and by `production_archive_test`, with bytes the same as before.

## 5. Checksum tests

- [x] 5.1 A wrong checksum of a plain package, one with peers, one named in `build`, a patched one, and in an archive, under Bazel 9.2.0 and 8.3.0.

## 6. Record

- [x] 6.1 The consumer's project before and after: every package's tree, and the time.
  - 2026-12-24, on a 16-core Mac, tarballs in the repository cache: fetching the install 152.2 s before and 14.2 s after, 12 of 3,030 packages downloaded. The same 3,200 trees (196,636 files, 14,569 links), 79 lockfiles of runs, and bytes of both archives. Making every package once takes 26.9 s before and 44.8 s after. Peak memory of the development archive's action 1.30 GB before and 1.27 GB after, of the production one 0.68 GB and 0.78 GB.
- [x] 6.2 README, wiki.
- [x] 6.3 Independent review; findings checked against a failing test.
  - 2026-12-24: three reviews. The checker of a whole tarball differed from Yarn's reader, and is now compared with it. A checksum Yarn leaves beside `conditions` went unchecked for a patched package and failed an install that reads every package; both are cases of `install_checksums_test`.
- [x] 6.4 The four roots and the integration tests.
  - 2026-12-24, on macOS: `bazel build //... && bazel test //...` passes in the four roots, and all 32 integration tests pass. The pull request merges only once CI passes on Linux and macOS.
