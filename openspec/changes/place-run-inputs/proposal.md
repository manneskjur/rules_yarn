## Why

`srcs` and `data` place an input at the path its label already has. An input
whose path in the project differs from its Bazel path cannot be given to a run
at all: a dependency's build output from a target that names it otherwise, a
directory from another repository, or a bundle a server expects beside its own
sources. A consumer's only recourse is a copying rule in the right package,
with the right output name, for each one.

## What Changes

- `yarn_run` and `yarn_run_test` gain `placed`, a map from a target to a path
  relative to the project. The target gives one file or one directory (a tree
  artifact), from any package or repository, and the run finds it there.
- The path need not exist in the checkout, nor be in the run's own workspace.
- A path that leaves the project, is not normalized, is under `node_modules`
  or `.yarn`, names `yarn.lock`, or overlaps another file of the project root
  or a declared output is refused at analysis, as for `srcs`. So is a target
  that gives no file or more than one.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `yarn-execution`: a package-script run takes inputs at paths of the
  consumer's choosing.

## Impact

`yarn/private/run/run.bzl`, the run's integration test, `e2e/install`, the
README. The driver already copies an extra input, file or directory, to the
project path its configuration gives; it now refuses a path that is taken or
leads out of the project. `srcs`, `data`, `outs` and `out_dirs` keep their
meaning, but `srcs` and `data` now refuse `node_modules`, `.yarn` and
`yarn.lock` in any case, and an output that exists before the script runs is
refused.
