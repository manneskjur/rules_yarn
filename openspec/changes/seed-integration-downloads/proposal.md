## Why

Each test in `tests/integration/` runs a Bazel of its own from an empty cache. It downloads the modules, Node.js and toolchains it needs on every run, about 400 MB for one that builds with llvm. A short network failure then fails a test that has nothing to do with it. That happened twice, on macOS runners, to `install_builds_bazel_8_test`: runs [51637764142](https://github.com/manneskjur/rules_yarn/actions/runs/51637764142) ("Unknown host: bcr.bazel.build") and [51648787439](https://github.com/manneskjur/rules_yarn/actions/runs/51648787439) ("Unknown host: github.com"). Bazel 8.3.0 never downloads again after a failed DNS lookup; 9.2.0 can.

Tracked as manneskjur/oja#5127.

## What Changes

- **What the tests' Bazels download is pinned**, by URL and SHA-256, in a generated list. The Bazel that runs the tests downloads it, and each test gets it as read-only inputs.
- **A nested Bazel reaches no host but `127.0.0.1`.** A download the list lacks fails at once, naming its URL.
- **A command writes the list.** Nobody edits it.
- **The consumer gives Node.js's digests.** Without them rules_nodejs downloads a list of digests that nothing pins.
- **CI keeps the downloads between runs.**

## Capabilities

### Modified Capabilities

None. Nothing here changes what the ruleset does or how a consumer uses it, so `.openspec.yaml` sets `skip_specs: true`.

## Impact

`tests/integration/`, `MODULE.bazel` and its lock, `.github/workflows/ci.yml`, `AGENTS.md`. The nested-Bazel tests run on macOS arm64 and on Linux x86_64. On other platforms, for which there is no list, they fail saying so.

## Not in this change

Documenting `node_repositories` for consumers, who have the same unpinned list of digests on Bazel 8.3.0. That is a change of its own.
