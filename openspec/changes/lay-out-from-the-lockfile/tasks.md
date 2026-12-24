## 1. Before the code

- [x] 1.1 Try the zip, the layout and the checks on the consumer's project (design.md, "What was tried first").
- [x] 1.2 Design reviewed by the coordinating session.
  - 2026-12-24: passed, with five points to settle and the zip writer to compare with Yarn's own code. All are in design.md.
- [ ] 1.3 Revised design approved.

## 2. Unpacking

- [ ] 2.1 `@yarnpkg/core` pinned beside Yarn, its digest checked against the npm registry; verified by the test that its worker is the one in `yarn.js`.
- [ ] 2.2 The corpus, against what the pinned Yarn installs in the test; failing first.
- [ ] 2.3 The action: checksum at the entry's own level, tree from the hashed bytes, links and colliding names refused. Verified by the unit cases of design.md, each seen to fail.
- [ ] 2.4 `node_modules.bzl`: a package with no check is refused; verified by an analysis test.

## 3. The install

- [ ] 3.1 Stand-ins and Yarn's copy of the lockfile; verified by the layout test, both ways.
- [ ] 3.2 The project's checksums in every lockfile handed on and for every package, with none of a stand-in's left; verified by the run and archive tests and a unit test.
- [ ] 3.3 Every real package used with `production`, `hoisted` or a loaded plugin; verified by their present tests and one test of what is downloaded.
- [ ] 3.4 The log says which way was taken and why; verified in `install_tarballs_test`.

## 4. Archives

- [ ] 4.1 Tarballs in place of cache files, each held to its checksum before Yarn starts; verified by the archive cases of design.md, each seen to fail, and by `production_archive_test`, with bytes the same as before.

## 5. Checksum tests

- [ ] 5.1 A wrong checksum of a plain package, one with peers, one named in `build`, a patched one, and in an archive, under Bazel 9.2.0 and 8.3.0.

## 6. Record

- [ ] 6.1 The consumer's project before and after: every package's tree, and the time.
- [ ] 6.2 README, wiki.
- [ ] 6.3 Independent review; findings checked against a failing test.
- [ ] 6.4 The four roots, the integration tests and CI.
