## 1. Archive

- [x] 1.1 `//tests/install:offline_production_test`: what an archive holds and what fails one, with the pinned Yarn over the fixture registry. Each guard was taken out in turn (2026-12-23): each failed a case.
- [x] 1.2 `//tests/integration:production_archive_test`, on Bazel 9.2.0 and 8.3.0: platforms, inputs, path mapping, two output bases, a source edit and the refusals.
- [x] 1.3 The rule, its driver and plugin, and `production_cache`.
- [x] 1.4 `e2e/install`: an archive of a real project.
- [x] 1.5 README and the extracted documentation.
- [x] 1.6 Independent review; findings checked against a failing test.
  - 2026-12-23: eight findings. The workspaces' own install scripts ran, and the archive held what they wrote or failed for want of their files; fixed, with a case. The original of a patched platform package is every platform's input: leaving it out fails the archive, since Yarn reads it, so the documents now say so and a case holds it. In checking that, another case was found and fixed: a package for another platform that is not an optional dependency was left out of the inputs, though Yarn fetches it. Cases added for a libc, a link out of the project and the umask, which nothing tested; a setting the network refusal made idle taken out; the message for overridden ranges, the undocumented refusal and design.md corrected; the rule loaded only by an install that uses it. The wiki, below.
  - 2026-12-23, after a second reviewer passed it: every system and CPU that `@platforms` and Node.js both name is mapped; `YARN_ENABLE_IMMUTABLE_CACHE` is back, so that a package the cache lacks fails for that reason and not for the network's (a case holds it); the platforms of each package are reported only for an install that archives are made of. The review of that found a CPU left out (`i386`), two systems Node.js's documentation does not name, taken out, and that an archive for Windows has Unix `.bin` links, which the README now says.
  - 2026-12-23, second pass, of those fixes: three small ones, fixed. A byte-order mark in a workspace's manifest failed the archive, any file named `package.json` was taken for a manifest, and the README said overridden ranges fail every archive.

The wiki was already stale at this change's base, for reasons of the layers
below; regenerating it is a change of its own, stacked on this one.
