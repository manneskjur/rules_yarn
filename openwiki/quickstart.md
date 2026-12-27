---
type: quickstart
title: Quickstart
description: What rules_yarn is and is not, and which page answers each common task — depending on it, adding a Yarn version, changing the launcher, running the tests, cutting a release, following the contributor workflow.
tags: [quickstart, navigation, bazel, yarn]
sources:
  - id: openwiki-source-a4bd6b79c62e34a3dbb09576
    resource: repo://.bazelignore
  - id: openwiki-source-164e2da859b5277df81c7d94
    resource: repo://.github/workflows/ci.yml
  - id: openwiki-source-8037e2358a2c4f9b2c722a11
    resource: repo://AGENTS.md
  - id: openwiki-source-9166404a3cbd4408b80101ce
    resource: repo://e2e/smoke/BUILD.bazel
  - id: openwiki-source-e27756e3a61ff66626b48e05
    resource: repo://e2e/smoke/MODULE.bazel
  - id: openwiki-source-d92bdd4d3d554717b6869e2d
    resource: repo://MODULE.bazel
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-044df30840b4f85a8f7d705c
    resource: repo://yarn/defs.bzl
  - id: openwiki-source-e8d8326f8a04a478f4895424
    resource: repo://yarn/private/extensions.bzl
  - id: openwiki-source-c20b05d8b903795173b9a3b2
    resource: repo://yarn/private/yarn_binary.sh.tpl
generated: { by: "claude-code", at: "2026-12-27T11:57:02.084Z" }
verified:
  - by: openwiki/0.11.0
    at: 2026-12-27T16:48:11.352Z
---

# Quickstart

`rules_yarn` delivers one exact Yarn version to a Bazel workspace and runs it
with a Bazel-managed Node.js runtime, so nobody needs Node.js, Yarn or Corepack
installed. It also installs a Yarn project's locked dependencies as Bazel
artifacts, every registry package fetched by Bazel with a pinned integrity, and
runs the project's own package scripts over them. All of it runs on Linux and
macOS. On Windows itself only the install, its packages and `yarn_run` do:
`yarn_binary`, `yarn_run_test` and the pin target start through a Bash script, and
the actions of `yarn_declarations` and `yarn_production_archive` ask Bazel for an
executor of Linux or macOS. A
build started on Windows for Linux asks for the actions Linux asks for, when the
install names its architectures and the settings the README lists are made.

The parts make different promises. `yarn_binary` runs the Yarn CLI and
nothing more: a command run through it gets no caching, sandboxing or
dependency-installation guarantees from Bazel. `yarn.install` is the part with
guarantees — integrity-checked fetching through Bazel's downloader, exactly the
lockfile's versions, an offline layout isolated from the host, no dependency
build scripts, one artifact per package, and a target per direct dependency,
such as `@npm//:node_modules/react`, holding only what that dependency needs.

`yarn_run` and `yarn_run_test` run a workspace's own `package.json` scripts as
Bazel actions and tests over what an install laid out. `yarn_declarations`
type-checks a workspace and gives its TypeScript declarations to the workspaces
that depend on it. An install can also give
a workspace's production dependencies, as data or as one archive per platform,
give the project in Yarn's hoisted layout, load the project's Yarn plugins, and
build named native modules on Linux. Each of these is off until the install
asks for it.

## Task routing

| I want to… | Open |
| --- | --- |
| depend on the ruleset and declare a Yarn target | [Public API surface](concepts/public-api-surface.md) |
| install a project's dependencies, or understand how that works | [Installing a project's dependencies](architecture/dependency-installation.md) |
| run a workspace's package scripts | [Launcher and execution model](architecture/launcher-execution.md#running-package-scripts) |
| compile a workspace's TypeScript declarations | [Launcher and execution model](architecture/launcher-execution.md#compiling-declarations) |
| get a production closure, an archive or a hoisted tree | [Installing a project's dependencies](architecture/dependency-installation.md#production-closures) |
| understand how a version string becomes `@yarn` | [Yarn distribution pipeline](architecture/distribution-pipeline.md) |
| add or change a supported Yarn version | [Version pinning and lockfiles](operations/version-pinning.md) |
| change how Yarn is launched, or debug a run | [Launcher and execution model](architecture/launcher-execution.md) |
| know which test layer covers a behavior | [Verification strategy](testing/verification-strategy.md) |
| cut a release or publish to the registry | [Releasing and publishing](operations/publishing.md) |
| make a change to this repository | [Development workflow](workflows/development-workflow.md) |

## The shape of a consumer

Two declarations in `MODULE.bazel` — a dependency on the ruleset plus a Node.js
toolchain, and a Yarn version through the `yarn` module extension — and one
`yarn_binary` target naming the resulting repository. The ruleset's Bazel
module is `parkrevil_rules_yarn`, so that is the name in `bazel_dep` and in
labels such as `@parkrevil_rules_yarn//yarn:defs.bzl`; the GitHub repository
and its release archives keep the name `rules_yarn`. Release 0.1.0 was the
module `rules_yarn`, and the README lists what to change when upgrading from
it. Then `bazel run` the
target; arguments after `--` reach Yarn unchanged, and Yarn runs in the
directory Bazel was invoked from.

Bazel 8.3.0 or newer. The ruleset declares that, so an older Bazel is turned
away while the module graph resolves rather than failing somewhere inside the
ruleset.

The ruleset is not in the Bazel Central Registry yet, so until it is, a
consumer adds a non-registry override next to the `bazel_dep` — an
`archive_override` on a release archive, whose integrity value is in that
release's notes, or `git_override`, or `local_path_override`. An override only
takes effect in the root module, so a module depending on
`parkrevil_rules_yarn` cannot pass it on and every root module downstream has
to repeat it. That is what
publishing removes, and the apparatus for it is already in place.

`e2e/smoke` is a working consumer that uses only the public API, and
`e2e/install` one that installs a real project with `yarn.install`.

## Five build roots

The repository root, `e2e/smoke`, `e2e/install`, `tests/host_parity` and
`tests/bcr` are separate Bazel modules, and the root excludes the other four from
package discovery. Building or testing everything means five invocations, one in
each directory, plus `bazel test //tests/integration:integration_tests` in the root, the
nested-Bazel tests, which are `manual` and so outside `//...`. CI does it on
Linux and macOS, but for `tests/host_parity`, where it builds and tests one
workspace on those two and builds it on Windows.
