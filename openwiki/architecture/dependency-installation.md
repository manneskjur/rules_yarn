---
type: architecture
title: Installing a project's dependencies
description: How pinned Yarn inputs become per-package Bazel artifacts and cacheable dependency archives.
tags: [yarn-install, repository-rule, module-extension, integrity, node-modules]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-21T12:13:52.400Z
sources:
  - id: openwiki-source-d92bdd4d3d554717b6869e2d
    resource: repo://MODULE.bazel
  - id: openwiki-source-03662065236e6ed9cea07f6b
    resource: repo://openspec/changes/archive/2026-10-05-extract-packages-from-tarballs/design.md
  - id: openwiki-source-73fd324955f975c877a99db0
    resource: repo://openspec/changes/archive/2026-10-05-extract-packages-from-tarballs/tasks.md
  - id: openwiki-source-8fb8a65196be59b25e803b94
    resource: repo://openspec/changes/archive/2026-10-05-install-yarn-dependencies/tasks.md
  - id: openwiki-source-a0e9e37d6ba8d0611e0d9fb0
    resource: repo://openspec/changes/archive/2026-10-07-per-package-targets/design.md
  - id: openwiki-source-9e003ae0d9981e801dc26d77
    resource: repo://openspec/changes/archive/2026-10-07-per-package-targets/tasks.md
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-0a3b1034f06d7d11f2f65afd
    resource: repo://yarn/private/install/archive.js
  - id: openwiki-source-5e468f7d2c202d45c6c999ba
    resource: repo://yarn/private/install/BUILD.bazel
  - id: openwiki-source-9e1e67b90ea3e259fedb1f39
    resource: repo://yarn/private/install/node_modules.bzl
  - id: openwiki-source-0d62f35222cb697418b5f7ff
    resource: repo://yarn/private/install/offline_production.bzl
  - id: openwiki-source-e6de4dfc0de4c8baadacc969
    resource: repo://yarn/private/install/offline_production.js
  - id: openwiki-source-6da6376cacb3a4c5f3725a78
    resource: repo://yarn/private/install/repository.bzl
  - id: openwiki-source-4ea75ec50617436e212f308e
    resource: repo://yarn/private/install/syml.js
generated: { by: "codex", at: "2026-12-21T12:13:52.400Z" }
---

# Installing a project's dependencies

`yarn.install` reads a project's manifests and lockfile. Its companion `@<name>_pin//:pin` target generates the integrity records required for a new lockfile. Bazel downloads tarballs from those records. The install repository checks the pinned Yarn configuration and determines the workspace layout against the downloaded inputs.

## Development packages

The install exposes `@<name>//:node_modules` and an individual target for each direct dependency. Each target provides the dependency links and reachable package artifacts from Yarn's pnpm layout. When a project declares its sources, a workspace target also carries the files and links needed to resolve its workspaces. The repository emits one directory artifact per store package. The extraction action validates the files it takes from a pinned tarball against the package manifest produced during preparation.

Named native packages can be built with node-gyp on Linux. The build uses Bazel's Node.js, Python and C/C++ toolchains together with a pinned GNU Make binary package for the Linux execution platform. On other platforms a target that requires a named native package fails when Bazel requests that package's build. Workspace targets whose closures exclude it can still use the install.

## Hoisted dependency archives

Enable `production_cache = True` to expose `@<name>//:production_inputs`. This target describes the archived-project inputs: declared manifests, lockfile, carried Yarn settings, checked cache entries, and configured plugins and their pinned responses. The install's supported architectures must include each platform requested by consumers of the cache.

`yarn_production_archive` resolves the Node.js and BSD tar execution tools and runs Yarn focus as a Bazel action with network access and lifecycle scripts disabled. A caller selects workspaces and an explicit target platform and may supply projected manifests that only remove dependencies. The default closure excludes development dependencies. A caller building or testing a workspace can request development dependencies explicitly.

The gzip-compressed tar archive records the root and workspace-local `node_modules` paths, along with relative links and executable modes. It normalizes owner and time metadata and omits the gzip header timestamp. The action uses dependency inputs, so changing workspace source files alone can reuse it. Consumers assemble the workspace sources or compiled outputs at the paths described by its links.

See the [Yarn documentation](../../README.md#installing-a-projects-dependencies) for install link checks, plugin settings, native build constraints, and the optional provider-based layouts.
