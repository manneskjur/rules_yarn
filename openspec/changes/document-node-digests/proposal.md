## Why

The README tells consumers to register Node.js 24.21.0 through `rules_nodejs` 6.7.5, which has no digests for that version. It downloads `SHASUMS256.txt` from nodejs.org and trusts it (`nodejs/private/fetch_node_repositories.bzl`). The README does not say so, nor how to avoid it.

## What Changes

- **The README says when the list is downloaded,** which depends on the consumer's lockfile and Bazel version, and shows how to give the digests in `node_repositories`.

## Capabilities

### Modified Capabilities

None. The ruleset does not change, so `.openspec.yaml` sets `skip_specs: true`.

## Impact

`README.md`. Nothing in the ruleset, and no upstream change.
