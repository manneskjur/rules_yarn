## Context

The run's configuration carries each extra input as `[project path, file]`, and
the driver copies it there writable, directories included
(`driver.js`, `copyExtra`). Only the rule derives that path from the label.

## Decisions

### A map from target to path

`attr.label_keyed_string_dict` (Bazel 8.3.0 and 9.2.0,
`StarlarkAttrModuleApi.java`). The path is the whole project path of the file
or directory, not a prefix for the target's own path: nothing is stripped, so
nothing has to be known about how the target names its output.

Alternative: a rule that wraps an input with its path, for use in `srcs`.
Rejected: a second public rule, for a thing said once at the point of use.

### One file or directory for each target

A path names one thing. A target giving several files would need a rule for
naming each under the path, and any choice (basename, short path, path within
the package) is wrong for some target. It is refused, and the message says what
to do: give one directory. A `yarn_run` with one of `out_dirs` does, as does
any rule that declares a directory.

### The checks are those of `srcs`

`placed` goes through the checks `srcs` and `data` go through, after the path is
known: nothing under `node_modules` or `.yarn`, no `yarn.lock`, no overlap with
the workspace target's files, another input or an output. What differs is that
the path is the consumer's own text, so it is also refused when absolute, not
normalized or leaving the project, as `outs` is.

### The disk has the last word

Analysis compares text, and macOS's file system takes `Node_modules` for
`node_modules`. Every comparison of paths takes names that differ in the case
of ASCII letters for one, on every host: two that differ only so are one path
or two depending on the disk, and a file placed inside a directory through the
other spelling would land there or beside it, and be refused or not by the
order the inputs are listed in. Two files of the checkout, or two workspaces,
are let be, since both are there. File systems fold more than ASCII, which
Starlark does not, so the driver asks the disk: it refuses an input whose path
is taken, or inside a directory that is another input or a `node_modules`, or
whose directory's real path is outside the project; an output already there or
inside such a directory; and, once the script has run, two outputs that are
one path or one inside the other. That holds for
`srcs` and `data` too, whose generated files could already be written into the
installed tree this way.

### Two inputs at one runfiles path, in a test

An action finds each input at its execution path. A test finds it in runfiles,
at its short path, which a file built in the target and in the exec
configuration shares, and which may lie inside a directory whose path is that
of the file's package: one silently replaced the other. The rule refuses both, comparing names in any
case, as macOS does. Two source files are let be: both paths lead to the one
source tree, so neither replaces the other.
Copying each such input to a path of its own would serve, at the cost of a
second copy of every input for a case with no known use.

## Risks

- In a test, two inputs whose runfiles paths a file system takes for one by more
  than the case of ASCII letters are not seen: Starlark cannot fold them, and
  the driver finds one file already standing for both.
- One target cannot be placed at two paths in one run, since the target is the
  key. A second target naming the same file (`alias`, `filegroup`) can. A
  message names an `alias` by the target it stands for, as Bazel gives it.
- A `package.json` placed, or in a placed directory, where the root's `workspaces`
  globs reach is a workspace the lockfile does not have, and Yarn refuses the
  project. Analysis cannot see what a directory holds.
