**Status: shelved on 2026-12-25.** The design works, but the time it was meant to save is already gone. Come back to it only if a client starts each run with an empty download cache.

## Why

Building one package's target fetches every tarball the pin file lists. A target that fetched only its own would do less. `lay-out-from-the-lockfile` has since removed most of the cost this was aimed at: on a CI runner, one process laying the project out took 425 s before it; with it, the install takes 15 s on a 16-core Mac, and has not been timed on that runner.

On a project of 79 workspaces and 3,020 tarballs, fetching all of them takes 2.8 s when they are in the download cache, and about 75 s when it is empty. The median workspace needs 1,789 of them, so most builds would still fetch most.

## What Changes

Nothing while it is shelved. `design.md` holds the design and the measurements.

## Capabilities

### Modified Capabilities

None. A build would give the same outputs from the same actions, so `.openspec.yaml` sets `skip_specs: true`.

## Impact

If taken up: `yarn/private/install/` and one new integration test. Consumers change nothing.
