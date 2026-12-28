## Why

The pin target asked the registry for every package each time it ran, whatever had changed. On a lockfile of 3,122 packages that step alone took 102 s, timed outside Bazel on macOS arm64, once; asking for five of them took 0.8 s. All 3,122 answers were what the pin file already held.

## What Changes

- The pin target keeps the pins the file has of the lockfile's `npm:` entries, and asks for the others. A pin is of exactly one resolution, as Yarn writes it in the lockfile: one of a patched package, of a URL or of git is never taken for the registry's package of that name and version, nor the other way round. One the install would refuse, or whose URL may carry a credential, is asked for again.
- `-- --all` keeps none.
- **BREAKING** for whoever ran the pin target to mend a pin that is wrong but well formed, or to follow a registry that changed: that takes `-- --all`.
- An argument it does not know is refused, where it was ignored.
- The file written does not show which pins were kept: every pin is written alike, in one order.

## Impact

`yarn/private/install/{pin.cjs,check.js}`, README, tests. The pin file's format does not change.

- What a kept pin leaves unchecked: whether it is right. Bazel holds the tarball to the pin's digest, and the package's files must match the `checksum` in `yarn.lock`. Yarn records none for a package limited to some platforms that is optional or has peer dependencies; for those the pin is the only check, as it was before.
- A change of registry cannot be seen: Yarn asks `registry.yarnpkg.com` unless told otherwise, whose answers name `registry.npmjs.org`, so a pin's host differs from the registry's as a rule.
- The downloads and requests of a project's Yarn plugins are pinned afresh each time: they depend on the whole project.

## Not done

- A `:check` target. A stale pin file fails the install in its plan, before any package is downloaded, and a bot can run the pin target and commit what changed.
- npm's shorter metadata, which took 98 s against 102 s.
