## Why

The ruleset is for any Yarn project, but its documentation, tests and change records name the consumer it was written for, and link to an issue tracker a reader may not be able to open. Nothing in what the ruleset does is specific to that consumer: a search of `yarn/` finds no such default, path or API name.

The README also does not say how this fork differs from upstream, or that `workspaces` was removed.

## What Changes

- **Change records** say "a 46-workspace project" or "the consumer". Every number, date and version stays.
- **Backstage's Yarn plugin** is described as what it is, a published third-party plugin. Its two fixtures are renamed, their bytes unchanged.
- **The README** gains "Differences from upstream", and two missing steps under "Upgrading from 0.2.0".
- **A shelved design**, `fetch-tarballs-per-package`, is recorded.

Each remaining name has a verdict in `design.md`.

## Capabilities

### Modified Capabilities

None. No behavior changes, so `.openspec.yaml` sets `skip_specs: true`.

## Impact

`README.md`, one attribute's documentation in `yarn/private/extensions.bzl`, comments and fixture names under `tests/`, and `openspec/changes/`.
