## Context

Each pinned tarball has a repository of its own, which Bazel fetches only when a target that names it is analysed. One target, `yarn_node_modules`, names them all, so analysing any package fetches everything.

Measured on 2026-12-25 on a 16-core Mac with Bazel 9.3.3 and `cd71259`, one run each, analysing one workspace of a project of 79 workspaces and 3,200 packages (3,020 tarballs, 421 MB):

| Case | Whole command | Install | All 3,020 tarballs |
| --- | --- | --- | --- |
| Fresh output base, downloads cached | 28.1 s | 14.9 s | 2.8 s |
| The same, repository contents cache filled | 5.2 s | 0.1 s | 0.5 s |
| Same output base, pin file changed | 15.9 s | 15.2 s | 0.2 s |

With an empty download cache, the 884 tarballs of the smallest workspaces took 21.7 s and the other 2,136 took 52.7 s. One workspace needs no tarball, two need 884, the median needs 1,789 and the largest 2,655.

## Goals / Non-Goals

**Goal:** analysing a package fetches the tarballs it reaches and no others.

**Non-goals:** the install's own time, which this does not change; archives, whose `:production_inputs` would still name every tarball.

## Decisions

- **Split `yarn_node_modules` into one target for each group of packages that depend on each other in a circle**, normally a group of one. Bazel allows no circular targets, and the measured project has circles: its 3,200 packages make 3,164 groups, the largest of 19. The install works the groups out from Yarn's own links.
- **Each group names its own tarballs and the groups it depends on.** A workspace's target names the groups of its direct dependencies. Nothing lists a workspace's tarballs: Bazel follows the targets.
- **Labels, providers, output paths, repositories and `MODULE.bazel.lock` stay as they are.**

A spike with that project's real graph and empty tarballs fetched exactly 1 repository for a package with no dependencies and 116 for one that reaches 116. Bazel 8.3.0 and 9.2.0 agreed, with `--lockfile_mode=off` and `update`. Analysing everything took 2.3 s split and 2.1 s as one target (9.2.0).

Tests to write first:

1. Building one of two unrelated packages asks the registry only for its own tarballs, on both Bazel versions, with and without a lockfile.
2. The same passes with the other package's tarball missing from the registry.
3. Two packages that depend on each other build, and so does one that depends on both.
4. A package named in `build` inside such a circle builds, and where it cannot be built, only what needs it fails.
5. Every output path and link of `e2e/install`, and every action key, is the same as before.

## Risks / Trade-offs

- **About 3,160 more targets** in the install repository of a project this size, analysed only when reached.
- **The saving depends on an empty download cache.** With one, it is about 53 s for the smallest workspaces and, estimated by share of files, 30 s for a typical one and 9 s for the largest. With the downloads cached it is under 3 s, once for each fresh output base.
- **It also depends on workspaces sharing few packages.** In this project most need most of them.
