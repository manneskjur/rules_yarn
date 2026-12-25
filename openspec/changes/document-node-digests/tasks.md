## 1. Document it

- [x] 1.1 Measure when `SHASUMS256.txt` is downloaded, under 8.3.0, 8.4.2, 8.5.0 and 9.2.0 (design.md).
- [x] 1.2 README: when it is downloaded, and `node_repositories`. Verified by comparing the digests with the test consumer's and with nodejs.org's list, and by a module made of the README's own blocks, which works under 8.3.0 and 9.2.0 with no lockfile and the list refused.
- [x] 1.3 Independent review.
  - The example did not say to replace the existing call, and pinned nothing beside it; a Bazel upgrade may discard the lockfile's digests; `bazel fetch --all` needs every platform; the signature is not checked by `rules_nodejs`. All four fixed.
- [x] 1.4 The four roots and the integration tests; wiki.
