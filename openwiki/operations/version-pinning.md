---
type: operations
title: Version pinning and lockfiles
description: Every pinned input in the repository, where each is declared, how a new Yarn version and its digest are added, and how lockfile enforcement differs between the root module and the consumer smoke module.
tags: [pinning, lockfile, bzlmod, integrity, maintenance]
sources:
  - id: openwiki-source-61e437e4689f6b29dc54938b
    resource: repo://.bazelrc
  - id: openwiki-source-a996efa61d56b86aea305719
    resource: repo://.bcr/presubmit.yml
  - id: openwiki-source-8037e2358a2c4f9b2c722a11
    resource: repo://AGENTS.md
  - id: openwiki-source-f317ee207e1653d2033c81a4
    resource: repo://CONTRIBUTING.md
  - id: openwiki-source-5ddddec9b291e745b3647f27
    resource: repo://e2e/install/.bazelrc
  - id: openwiki-source-bc52b7fdf1f189e434bbea21
    resource: repo://e2e/smoke/.bazelrc
  - id: openwiki-source-549241bca0b004f1752341b2
    resource: repo://e2e/smoke/.bazelversion
  - id: openwiki-source-e27756e3a61ff66626b48e05
    resource: repo://e2e/smoke/MODULE.bazel
  - id: openwiki-source-d92bdd4d3d554717b6869e2d
    resource: repo://MODULE.bazel
  - id: openwiki-source-01bd775b2b199eca72dcc70e
    resource: repo://tests/bcr/.bazelrc
  - id: openwiki-source-cbb7c78690cd64711a0bd498
    resource: repo://tests/fixture_registry/harness.sh
  - id: openwiki-source-7a36e9ae4f91db8a758dff60
    resource: repo://tests/install/zip_worker_test.js
  - id: openwiki-source-4d1c6b2c9f156f6176f800c9
    resource: repo://tests/integration/bazel_binary_test.sh
  - id: openwiki-source-dbc74d28193fcb310b3e1626
    resource: repo://tests/integration/BUILD.bazel
  - id: openwiki-source-f4aa5fceaa5d2d2f0eadb0d8
    resource: repo://tests/integration/downloads.bzl
  - id: openwiki-source-6d6a780c5679ea526fd316e5
    resource: repo://tests/integration/install_consumer/.bazelrc
  - id: openwiki-source-bfe00a88896432bdfb87d372
    resource: repo://tests/integration/install_consumer/MODULE.bazel
  - id: openwiki-source-54cb3755a45dede111be5d90
    resource: repo://tests/integration/update_downloads.js
  - id: openwiki-source-9e1e67b90ea3e259fedb1f39
    resource: repo://yarn/private/install/node_modules.bzl
  - id: openwiki-source-1b45d830246f5a98a2f619fb
    resource: repo://yarn/private/install/platforms.bzl
  - id: openwiki-source-4a8aac35345f6fe313b4b1d6
    resource: repo://yarn/private/native/BUILD.bazel
  - id: openwiki-source-558fc398edf73c4ee97ac834
    resource: repo://yarn/private/posix/BUILD.bazel
  - id: openwiki-source-53f43c678872a0db985db4a0
    resource: repo://yarn/private/run/plugin.cjs
  - id: openwiki-source-847ceba95f7fcfa239c5f25b
    resource: repo://yarn/private/versions.bzl
generated: { by: "claude-code", at: "2026-12-28T21:59:14.152Z" }
verified:
  - by: openwiki/0.11.0
    at: 2026-12-28T21:59:14.152Z
---

# Version pinning and lockfiles

Nothing in this repository resolves a version at build time from whatever is
newest. Every external input is named exactly once, and the places it is named
are few enough to list.

## Where pins live

| File | Pins |
| --- | --- |
| `MODULE.bazel` | Bazel module dependencies and their versions; js-yaml 4.3.0, by URL and the npm registry's integrity, which `yarn.install` reads YAML with; the Node.js version used for development and the Yarn version used by the ruleset's own tests; the Bazel 9.2.0 and 8.3.0 binaries the nested-Bazel tests run, one per platform by SHA-256; the TypeScript releases the declarations tests compile with, by the npm registry's integrity |
| `MODULE.bazel.lock` | the resolved graph and the registry file hashes behind it |
| `.bazelversion` | the Bazel release |
| `yarn/private/versions.bzl` | every Yarn version the ruleset can fetch, with its integrity digest, and the version and digest of the `@yarnpkg/core` it is built from |
| `e2e/smoke/MODULE.bazel`, `e2e/smoke/MODULE.bazel.lock`, `e2e/smoke/.bazelversion` | the same, for the CLI consumer module |
| `e2e/install/MODULE.bazel`, `e2e/install/MODULE.bazel.lock`, `e2e/install/.bazelversion` | the same, for the `yarn.install` consumer module |
| `e2e/install/yarn.lock`, `e2e/install/yarn_pins.json` | the npm packages that module installs, and each tarball's URL and SHA-512 integrity |
| `tests/host_parity/MODULE.bazel`, `tests/host_parity/MODULE.bazel.lock`, `tests/host_parity/.bazelversion`, `tests/host_parity/yarn.lock`, `tests/host_parity/yarn_pins.json` | the same, for the module CI installs on every host |
| `tests/bcr/MODULE.bazel` | the same, for the module the registry presubmit runs — no lock, for the reason below |
| `tests/integration/install_consumer/MODULE.bazel` | the same, for the consumer the nested-Bazel tests copy — no lock either |
| `tests/integration/downloads_macos_arm64.json`, `tests/integration/downloads_linux_x86_64.json` | every file the nested-Bazel tests' Bazels download from other hosts, by URL and SHA-256 — generated, never edited |
| `tests/fixture_registry/harness.sh` | the `packageManager` Yarn version it writes into the test projects |

`MODULE.bazel` also declares `bazel_compatibility = [">=8.3.0"]`, which pins
the other direction: not what this repository depends on, but the oldest Bazel
a consumer may bring. Below it Bazel refuses the module while resolving,
naming the ruleset, rather than failing inside it.

The other modules are separate Bazel modules with their own roots. Each
depends on the ruleset through a non-registry override pointing at the
repository root, which is why each has its own module file rather than
participating in the root module's resolution.

## The Yarn digest table

`versions.bzl` holds two things: a URL template parameterized by version, and a
map from version to a record holding the Subresource Integrity digest. Adding a version means adding
one entry to that map. The file's own comment records where a digest may be
checked against an upstream record — the `bin/yarn.js` file of the
`@yarnpkg/cli-dist` package on the npm registry, or the hash recorded for that
version in Corepack's configuration — because the bundle is served from the
same location Corepack uses.

The record also holds the version and digest of the `@yarnpkg/core` that Yarn is
built from. An install runs one file of it, Yarn's own program for making a
package's zip. The version is in `packages/yarnpkg-core/package.json` at Yarn's
tag, and the npm registry publishes the digest. `zip_worker_test`, run for each version, requires
that file to be the program inside `yarn.js`, so a pair that does not belong
together fails.

The table records no cache key. An install also refuses a lockfile
written for another cache format, but it asks the selected Yarn for the cache
key it expects.

js-yaml's pin follows the Yarn version. `yarn.install` reads `.yarnrc.yml`
itself, with the parser Yarn uses: 4.3.0 is what Yarn's own lockfile resolves
at the 4.18.0 tag. Yarn reads `yarn.lock` on its own. A new Yarn
version whose lockfile resolves another js-yaml means changing this pin too.

A version absent from this map cannot be requested: the module extension rejects
it during evaluation, before any network access. A digest that does not match
what the URL serves fails the fetch. Between them there is no path by which a
build silently gets a different Yarn than the one named.

A new Yarn version may also have new commands. A run with
`reached_workspaces_only` refuses only the ones `WHOLE_PROJECT` in
`yarn/private/run/plugin.cjs` lists, so that list has to be checked against each
new version; see [What a run
reaches](../architecture/launcher-execution.md#what-a-run-reaches).

## Lockfile enforcement is declared per module root

Each root states its own mode, because Bazel reads the `.bazelrc` of the
module root it was invoked in and one root's setting does not reach another.
A root that states nothing gets Bazel's default, `update`, which rewrites a
stale lock without reporting anything — or writes one where none was wanted.

| Root | Mode | Why |
| --- | --- | --- |
| the repository | `error` | the committed lock is authoritative for every checkout |
| `e2e/smoke` | `error` | the same, for the configuration it checks |
| `e2e/install` | `error` | the same |
| `tests/host_parity` | `error` | the same |
| `tests/bcr` | `off` | the registry presubmit resolves it under several Bazel versions, and a lock written by one fails under another |
| `tests/integration/install_consumer` | `off` | each nested-Bazel test resolves its own copy from scratch |

`tests/bcr` keeps no lockfile at all. It had one briefly — Bazel's default
wrote it and a commit carried it in, while the documentation said the module
kept none — which is why that root now states `off` rather than relying on
nobody running Bazel there.

## Changing a pin

Refreshing the locks after a dependency change is four invocations, one per
root that keeps a lock:

```shell
bazel mod deps --lockfile_mode=update
```

Run it in the repository root, in `e2e/smoke/`, in `e2e/install/` and in
`tests/host_parity/`, and commit the locks. `tests/bcr` has nothing to refresh.

Changing what `e2e/install` installs means two more steps: regenerating its
`yarn.lock` with the pinned Yarn, then its pin file with
`bazel run @npm_pin//:pin`. The error mode makes a forgotten refresh
fail loudly on the next build rather than producing a drifted checkout.

## The Bazel the nested-Bazel tests run

The tests in `tests/integration` run a Bazel of their own inside the test.
That Bazel is not Bazelisk's choice at run time: `MODULE.bazel` fetches the
9.2.0 binary with `http_file`, one repository per platform, each pinned by the
SHA-256 Bazel publishes beside the release, and an alias picks the host's.
It must be the version in `.bazelversion`, and
`//tests/integration:bazel_binary_test` runs the binary with `--version` and
fails if it is not, so a change to one is a change to both.

Bazel 8.3.0, the oldest version the module supports, is pinned the same way for
the fourteen tests that run under both. `//tests/integration:bazel_8_binary_test`
holds it to the version in `tests/integration/bazel_8.version`. The aliases and
the tests are `manual`, so a root `//...` does not fetch either binary.

What those Bazels download is pinned too. The `integration_downloads` repository
rule downloads the host platform's list, each file by its SHA-256, and fails on a
platform without one: CI runs these tests on macOS arm64 and Linux x86_64 only.
After a change to what the tests download, run this on each of the two:

```shell
bazel run //tests/integration:update_downloads
```

It runs the tests with every download passing through a server on `127.0.0.1`,
which notes each URL and digest, and writes the list whole. An archive is also held
to the digest its own rule pins; a registry's file is trusted as the registry gave
it then, as in a lockfile. The registry's `metadata.json` files are left out,
because the registry rewrites them; Bazel reads them only to find yanked versions,
which these tests therefore do not check for.

## Development-only pins

The Node.js toolchain registration, the test-only Yarn distribution, the
testing framework, the Bazel binaries above and the TypeScript releases below are all
declared as development dependencies of the root module: they are needed to build and test the ruleset,
not to consume it. A consumer supplies its own Node.js toolchain and declares its
own Yarn version.

`yarn_declarations` is tested with TypeScript 4.9.5, 5.6.3, 5.9.3, 6.0.3 and
7.1.2, each an `http_archive`. TypeScript 7's compiler is a program for each
platform, so four more archives hold it. 5.6.3's tarball is also fetched as a
file, which the nested-Bazel test serves from its registry. A consumer's
declarations are compiled with the TypeScript of its own lockfile.

Some declarations are not development-only, because `yarn.install` needs them
in a consumer's build. Every install needs four: the six
per-platform Node.js repositories of `rules_nodejs`'s default toolchain, which the install repository runs Yarn on
before any toolchain can be resolved; the js-yaml archive; the pinned
`@yarnpkg/core`, which the module extension downloads; and `bazel_features`
1.47.1, which says whether Bazel has the `target_type` of `actions.symlink` that
links on Windows need. `yarn_production_archive`
also needs `tar.bzl` 0.10.9, whose registered bsdtar toolchain writes the archive.
The four per-platform repositories of that bsdtar are development-only: a test uses them.

Three more modules serve native builds: `platforms`, `rules_cc` and
`rules_python`. So do two repositories of GNU make 4.4.1, conda-forge's build for
each of Linux x86_64 and aarch64, pinned in `MODULE.bazel` by URL and SHA-256 and
fetched only where a build takes one. The C/C++ and Python toolchains and that make
are used only when an install names packages in `build`. Two of the modules are used without it: every install
loads `.bzl` files of `rules_cc`, and an install's tree and
`yarn_production_archive` read their target's operating system and CPU from the
constraints of `platforms`.
`MODULE.bazel` also registers the two toolchains of `yarn/private/native`, which
say where a native module can be built and give it make, and the two of `yarn/private/posix`, which
say where the actions of `yarn_declarations` and `yarn_production_archive` run.
Those registrations are not development-only either, so a consumer adds none.
