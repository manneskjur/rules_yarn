## What was measured

On macOS arm64 on 2026-12-25, a module with only `rules_nodejs` 6.7.5 and `node.toolchain(node_version = "24.21.0")`, fetching `@nodejs_darwin_arm64`. "Refused" means a `--downloader_config` rewrote the URL of `SHASUMS256.txt` to a closed port.

| Case | 8.3.0, 8.4.2 | 8.5.0, 9.2.0 |
| --- | --- | --- |
| No lockfile, the list refused (8.3.0 and 9.2.0 only) | fails on the list | fails on the list |
| First run with a lockfile | the lockfile holds the digests, in `generatedRepoSpecs` | the same, in `facts` |
| That lockfile, a new output base, the list refused | works, `--lockfile_mode=error` too | the same |
| That lockfile, a second `node.toolchain` added, the list refused | fails on the list | works |
| `node_repositories` given, no lockfile, the list refused (8.3.0 and 9.2.0 only) | works | works |

The independent review measured two more, with the list refused:

- A lockfile of another Bazel version fails on the list: 8.3.0 to 8.4.2, 8.4.2 to 8.5.0, 8.3.0 to 9.2.0 and 8.5.0 to 9.2.0. 9.2.0 to 9.4.0 works. Bazel discards a lockfile of another format version, `facts` included.
- `node_repositories` in a second `node.toolchain` beside the first fails on the list under 8.3.0 and 9.2.0: `nodejs/extensions.bzl` keeps the first toolchain of a name.

So the gap is not 8.3.0's alone. `module_ctx.facts`, which `rules_nodejs` uses where Bazel has it, covers an extension evaluated again, and neither a missing lockfile nor one of another format.

That `bazel fetch --all` and `bazel vendor` fail for a platform `node_repositories` lacks was not run to its end: it follows from `BazelFetchAllFunction`, which fetches every repository an extension makes, and `nodejs/repositories.bzl`, which fails for such a platform.

## Decisions

- **The default example stays short.** A consumer who commits the lockfile has the digests pinned, so the list is an option and not part of the installation.
- **The digests shown are the ones `tests/integration/install_consumer/MODULE.bazel` uses,** so `nested_downloads_test` runs them under both versions.
