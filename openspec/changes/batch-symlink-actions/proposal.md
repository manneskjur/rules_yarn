**Status: shelved on 2026-12-27.** The design works, but is slower than what it would replace. Come back to it only if a profile of a real build shows real time in `UnresolvedSymlink` actions.

## Why

Each link of an install is an action of its own, `UnresolvedSymlink`. A project of 3,200 packages has 14,701 of them in each configuration, more than half of its install's 26,467 actions. A few actions that each make many links would cut that count.

## What Changes

Nothing while it is shelved. `design.md` holds the design and the measurements.

## Capabilities

### Modified Capabilities

None. A build would give the same outputs, so `.openspec.yaml` sets `skip_specs: true`.

## Impact

If taken up: `yarn/private/install/node_modules.bzl` and one small program. Consumers change nothing.
