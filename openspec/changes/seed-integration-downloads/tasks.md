## 1. Refuse what is not pinned

- [x] 1.1 `nested_downloads_test`, under 9.2.0 and 8.3.0: modules and Node.js come from what the test was given, a file on 127.0.0.1 is downloaded, and a file and a module nobody pinned are refused at once, by name.
  - 2026-12-25: before the change both refusals failed, since Bazel went to `github.com` and `bcr.bazel.build`.
- [x] 1.2 `consumer.sh` gives every nested Bazel the registry, the `--distdir`s and the closed port; `install_downloader_test` and `install_plugins_test` fit their own downloader configuration to it. Verified by both.
- [x] 1.3 The consumer's `node.toolchain` has Node.js's digests. Verified by 1.1, whose Node.js case otherwise asks for `SHASUMS256.txt`.

## 2. The lists

- [x] 2.1 `integration_downloads`, and `update_downloads`, which records them.
- [x] 2.2 The list for macOS arm64, recorded by the command. Verified by every integration test, with the closed port.
  - 2026-12-25: 361 files, recorded over a list with a wrong digest in it.
- [x] 2.3 The list for Linux x86_64, recorded by the command in a container. Verified by the same in CI.
  - 2026-12-25: recorded, 363 files. The registry's files, and every other file both lists hold, have the digests of the macOS list.
  - 2026-12-25, CI run 51702024005: all 34 passed on Linux x86_64 with the closed port, 21 of them in `linux-sandbox`, 19 with `block-network`.
- [x] 2.4 A wrong digest in a list fails the fetch; a platform without a list is told so.
  - 2026-12-25, by hand: the fetch failed with "Checksum was …", naming the URL; for macOS x86_64 the rule said there is no list, and which platforms have one.

## 3. CI and records

- [x] 3.1 CI keeps the downloads. Verified by a run that finds them.
  - 2026-12-25, run 51715617518, Ubuntu: 857 MB restored under the key the run before saved.
- [x] 3.2 AGENTS.md, wiki.
- [x] 3.3 Independent review; findings checked against a failing test.
  - The lists held `metadata.json`, which the registry writes again; an old list with a file gone could not be replaced; the recorder kept a passing HTTP error; CI's key lacked `yarn/private/versions.bzl`. All four fixed. The recorder was checked against a stand-in for the network: it recovers from one 503, and writes no list after a lasting one.
- [x] 3.4 The four roots and the integration tests.
  - 2026-12-25, macOS arm64: the four roots and all 34 integration tests.
