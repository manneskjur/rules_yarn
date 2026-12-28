---
type: architecture
title: Launcher and execution model
description: How the yarn_binary rule resolves toolchains, expands a shell launcher, finds Node.js and the Yarn entry point through runfiles, and controls the working directory and environment Yarn runs under, and how yarn_run and yarn_run_test run a package script.
tags: [rule, toolchain, runfiles, launcher, bazel-run]
sources:
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-3d6f6e8fea0b39e970d5b634
    resource: repo://tests/declarations/declarations_test.js
  - id: openwiki-source-25f63b030c3f0e2fac6bb9a3
    resource: repo://tests/integration/declarations_test.sh
  - id: openwiki-source-6584b7cfe049162746e781bb
    resource: repo://tests/integration/install_projection_test.sh
  - id: openwiki-source-9a6b944b8db33142d18aee3f
    resource: repo://tests/integration/run_inputs_test.sh
  - id: openwiki-source-6bc84226c884c8e0b732d8ea
    resource: repo://tests/integration/run_scripts_test.sh
  - id: openwiki-source-8a52f3cc97aa21919ea82129
    resource: repo://tests/launcher/launcher_test.sh
  - id: openwiki-source-fcdc68f3e44110f07c155369
    resource: repo://tests/launcher/testdata/yarn_path_project/.yarnrc.yml
  - id: openwiki-source-d066155d67929b81ea0f151f
    resource: repo://tests/launcher/yarn_cli_test.sh
  - id: openwiki-source-8c5a4ac6ba56a45c4b4050fd
    resource: repo://tests/run/driver_test.js
  - id: openwiki-source-6ddb72d7945fe968c53adefe
    resource: repo://tests/run/plugin_test.js
  - id: openwiki-source-eb3dcfac0b874f311a6353ac
    resource: repo://tests/yarn_binary/yarn_binary_tests.bzl
  - id: openwiki-source-7d7229657c986494ef010b00
    resource: repo://yarn/private/declarations/declarations.bzl
  - id: openwiki-source-9e17469963fc6c925c87da06
    resource: repo://yarn/private/declarations/declarations.js
  - id: openwiki-source-fb86be238b014b1623c55de4
    resource: repo://yarn/private/declarations/manifest.js
  - id: openwiki-source-9e1e67b90ea3e259fedb1f39
    resource: repo://yarn/private/install/node_modules.bzl
  - id: openwiki-source-f25531ccc0e0de3ac109650a
    resource: repo://yarn/private/install/pin_entry.bzl
  - id: openwiki-source-65e4c1ca2c8f7cc751e096c7
    resource: repo://yarn/private/install/pin_repository.bzl
  - id: openwiki-source-6da6376cacb3a4c5f3725a78
    resource: repo://yarn/private/install/repository.bzl
  - id: openwiki-source-54e97e2384da1dd9104dfb0e
    resource: repo://yarn/private/run/driver.js
  - id: openwiki-source-53f43c678872a0db985db4a0
    resource: repo://yarn/private/run/plugin.cjs
  - id: openwiki-source-16100a98bebfcff7ed1223f3
    resource: repo://yarn/private/run/run.bzl
  - id: openwiki-source-d9081795909674dafc7044aa
    resource: repo://yarn/private/yarn_binary.bzl
  - id: openwiki-source-c20b05d8b903795173b9a3b2
    resource: repo://yarn/private/yarn_binary.sh.tpl
generated: { by: "claude-code", at: "2026-12-28T16:53:52.984Z" }
verified:
  - by: openwiki/0.11.0
    at: 2026-12-28T20:32:55.628Z
---

# Launcher and execution model

`yarn_binary` produces an executable whose only job is to start one JavaScript
file with one Node.js binary, both taken from the build rather than from the
machine. Everything below exists to make that true at run time, not just at
analysis time.

## Analysis: what the rule resolves

The rule declares two toolchain types and uses each for one thing:

- `@rules_nodejs//nodejs:runtime_toolchain_type` supplies `nodeinfo`. The rule
  reads `nodeinfo.node`, the Node.js **file**. `rules_nodejs` models a runtime
  either as a file or as a bare host path, never both, so an empty `node` means
  the resolved toolchain points at some path on the machine. That case fails
  analysis with a message naming the host path and telling the reader to
  register a toolchain that sets `node`. This is where the ruleset's
  no-host-tools guarantee is actually enforced.
- `@rules_shell//shell:toolchain_type` supplies `path`, the interpreter for the
  target platform. It becomes the launcher's `#!` line.

The entry point comes from the mandatory `yarn` attribute, restricted to a
single `.js` or `.cjs` file.

## Analysis: what the rule builds

One action: `expand_template` over a checked-in template, producing an
executable named after the target. Three placeholders are substituted — the
Node.js runfiles path, the Yarn runfiles path, and the shell interpreter.

The two runfiles paths are quoted with `shell.quote` because they are
interpolated into shell word positions inside the script. The interpreter path
is not quoted: it lands on the `#!` line, which the kernel parses literally, so
quoting it would produce an unusable launcher.

A small helper converts a `File` into the path `rlocation` expects: files from
the main repository are prefixed with the workspace name, and files from an
external repository have their `../` prefix stripped.

## Runfiles composition

The launcher needs three things at run time and gets them from three sources:

- the Node.js file and the Yarn entry point, added directly;
- the entry point target's own default runfiles, merged in, so an entry point
  that is a `filegroup` with `data` keeps its runtime resources;
- `@rules_shell//shell/runfiles`, merged in, because the template sources the
  Bash runfiles library.

## Run time: the launcher script

The script begins with the standard Bash runfiles initialization snippet, which
locates the runfiles library through a directory, a manifest, or a sibling
`.runfiles` tree — whichever is available.

It then resolves both paths with `rlocation` and fails with a specific message
if either lookup comes back empty, rather than letting Node.js report a missing
file. Because `rlocation` can return a path relative to the current directory,
both results are made absolute before anything changes directories. So are
`RUNFILES_DIR` and `RUNFILES_MANIFEST_FILE`, which the launcher exports for an
entry point that finds its own files in the runfiles, as an install's pin
target does.

Two environment variables are exported unconditionally, overriding whatever the
caller set: `YARN_IGNORE_PATH=1`, so a project's `yarnPath` setting cannot
redirect execution to a different Yarn, and `YARN_ENABLE_TELEMETRY=0`.

Finally the working directory is set. Under `bazel run` Bazel starts the binary
inside its runfiles tree and records the user's directory in
`BUILD_WORKING_DIRECTORY`; the launcher changes into it so Yarn operates on the
project the user was standing in. When that variable is absent — the executable
run directly — the current directory is left alone. The last statement is an
`exec`, so Yarn replaces the launcher process and its exit status and output
streams are the target's.

## Running package scripts

`yarn_run` runs one script of a workspace's `package.json` as a build action,
and `yarn_run_test` runs one as a test. Both take a workspace's target from
`yarn.install`, which needs `sources`. The test starts through the same
launcher as `yarn_binary`; the action runs Node.js directly. Both then run the
same driver, `yarn/private/run/driver.js`. So `yarn_run` works on a Windows
host, and `yarn_run_test`, whose launcher is a Bash script, does not.

The driver builds a project root in scratch space. It holds the `package.json`
and writable copies of the files of each workspace the run's workspace reaches,
the `package.json` of every other workspace, `yarn.lock`, the rule's extra
inputs, and the links Yarn wrote between the workspaces. A rule can leave the
other workspaces out; see [What a run reaches](#what-a-run-reaches). The only
link out of it is `node_modules/.store`, which leads to the installed
packages. The driver makes each link from the relative target the rule's listing
gives it, and does not read the link Bazel wrote, whose target Bazel on Windows
makes absolute. On Windows a link to a directory is a junction, and a `.bin`
entry is a symbolic link, which the account must be allowed to make. The driver
then starts the install's Yarn with `rules-yarn-run
<workspace> <script> <args>`, a command of the ruleset's own Yarn plugin. The
plugin runs the script through Yarn's script API. It also registers a linker
that reads the installed tree, so Yarn finds each package without an install
state. The project's own Yarn plugins are not loaded.

The script's environment is built from nothing. Yarn's own network is off,
home, temporary and cache folders are in the scratch space, and `CI` is `true`
unless the target says otherwise. On Windows the run also sets the variables
Windows programs look for, and puts the system's directories, found through
`SystemRoot`, on `PATH` in place of `/usr/bin` and `/bin`. `env` adds variables,
but not one the run sets itself; on Windows, where names that differ in case are
one variable, not one in another case either. A test's script also gets the
variables of Bazel's test protocol that mean something in the project root.

A `yarn_run_test` with a `shard_count` runs as several tests at once. Its
`shard_args`, such as `--shard={shard}/{total}`, tell the script which part of the
test each one is: the driver fills in the shard's number, from 1, and the number
of shards, puts the arguments after the test's others, and creates
`TEST_SHARD_STATUS_FILE`, without which Bazel fails a sharded test. A test that
Bazel does not shard gets none of them. Nothing checks that the script heeds them.

For `yarn_run`, each declared output is copied out after the script succeeds.
A missing output, or a symbolic link in one, fails the action. The rule has to
be in the workspace's own package, so that a declared output's path is its
path in the project. An output whose path is there before the script runs is
refused.

Further inputs come in two ways. `srcs` (`data` for a test) puts an input at its
own path in the project. `placed` puts a target's one file or directory at a
path the rule names; the target may be of any package or repository, and the
path need not exist in the checkout. Analysis refuses a path in `placed` that
leaves the project, is under `node_modules` or `.yarn`, names `yarn.lock`, or
overlaps another file of the run, an output, or the `package.json` of a workspace
the run leaves out. It takes names that differ only
in the case of ASCII letters for one name, except between checked-out files at
their own paths. The driver asks the file system too. It refuses:

- a path that is already in the project, under whatever spelling;
- a path inside a `node_modules`, or inside a directory that is itself an
  extra input;
- a path that leads out of the project through a link;
- on Windows, a path, an output's too, that holds a `\` or a `:`, or a name ending
  in a dot or a space, since Windows takes it for another path.

The actions name every file as an argument Bazel can map, so under
`--experimental_output_paths=strip` and a sandboxed or remote strategy the
result of one configuration is found in the cache for another. The flag is
experimental, neither rule needs it, and it changes nothing for a test.

### What a run reaches

A workspace reaches:

- itself and the root;
- each workspace whose directory encloses one it reaches, or whose `workspaces`
  declares one;
- each workspace that it, or a package it reaches, depends on;
- each workspace holding a directory that one of those links with `link:`.

The install works this out with Yarn; see [A target per
workspace](dependency-installation.md#a-target-per-workspace).

By default a run has every workspace's `package.json` and the project's whole
`yarn.lock`, so any change to a manifest or to the lockfile runs the script
again. A rule that sets `reached_workspaces_only = True` gives its run the
`package.json` of the workspaces above alone, and a `yarn.lock` with only the
entries of the project's that they resolve to, as Yarn's own code writes them.
Yarn then knows no other workspace. So editing another workspace's `package.json`, or
changing the version of a package only other workspaces depend on, does not run
the script again, but for the two limits at the end of this section.

A workspace whose directory holds another workspace's, as the root's does, always
has every workspace. Its scripts are where a project keeps the checks of all its
workspaces.

Yarn finds nothing wrong with a project of the reached workspaces alone, so a
check of the whole project would pass having checked a part. The run's plugin
therefore refuses, in the run's own project, Yarn's commands that look for
workspaces through the whole project, such as `yarn constraints`, `yarn dedupe` and `yarn workspaces list`,
naming the attribute; the README lists them. The driver then fails the run even
if the script hides the refusal, as a pipe does. They are
refused in a copy of that project too, but not in a project the script makes for
itself.

**Do not set `reached_workspaces_only` for a script or tool that finds the
workspaces itself**, by a glob over `package.json` files for example. Nothing
refuses it, and it can pass having checked less.

In no case does a run have the files or the installed packages of a workspace
its own does not reach.

A run has each `package.json` whole, as it is in the checkout, though the install
may read only some of its fields. So where the install projects its manifests,
editing a script runs it again and installs nothing. A new script can be named
by the next build. A name the workspace
does not have is refused at analysis. See [What installs
again](dependency-installation.md#what-installs-again).

An extra input at the path of the `package.json` of a workspace the run does not
have is refused at analysis, naming `reached_workspaces_only`, whether it is there
in the checkout or `placed` puts it there.

The root's `package.json` and every other file of `sources` that belongs to the
root are inputs of every run, with or without the attribute, so editing one runs every
script again. So does a change to a `.yarnrc.yml` setting that the install carries, other than the limits
`pnpmInstallConcurrency` and `taskPoolConcurrency`.

Two known limits run a script again though nothing it loads changed:

- Yarn installs a package with peer dependencies once for all the workspaces
  that give it the same peers, in a directory named after one of them. A change
  to the dependencies of any workspace that uses the package, or adding one that
  does, can change that name. The other workspaces' scripts then run again.
- On Bazel 8.3.0 every `yarn_run_test` runs again when any package's version
  changes, because Bazel lists the install's packages in each test's runfiles.
  Bazel 9 does not by default. `yarn_run` actions have no runfiles, so they are
  not affected.

### What is not isolated

Three things are not isolated:

- `PATH` holds the host's `/usr/bin` and `/bin` after Node.js's directory, or on
  Windows `System32` and the directory it is in.
- The network is blocked only where Bazel's execution strategy can block it.
- The scratch directory's path differs on every run, so an output that records
  it differs too.

## Compiling declarations

`yarn_declarations` type-checks one workspace and gives its TypeScript
declarations as a directory. It runs no script and no Yarn. Its driver,
`yarn/private/declarations/declarations.js`, builds the same kind of scratch
project and runs the `tsc` of the TypeScript the workspace declares, or else the
root's, over a configuration that extends the consumer's.

A workspace it depends on is there as its declarations and a `package.json`
whose entry points name them, not as its sources. So an edit that leaves a
workspace's declarations as they were compiles no dependent again. Of a
`package.json` only the fields TypeScript resolves modules by and the names of
dependencies are kept, unless `srcs` or `data` holds the file.

An import by name has to be declared twice over. The `package.json` of the
workspace, or of one whose directory holds it, as the root's does, has to name
the package, since only then does Yarn link it where TypeScript looks, unless
the tsconfig's `paths` maps the name to the workspace's source. `deps` has to name the `yarn_declarations` of an imported
workspace. An import that does resolve to a workspace `deps` leaves out, as
through the root's link, is refused, naming both.

TypeScript writes to a directory apart. Each output then goes to its place under
`out_dir`, with the relative imports and references in it named from there. A
declaration that would hold a path of the run, or name a file other than
JavaScript that a dependent does not get, fails the build.

Under `skipLibCheck` TypeScript takes a type it cannot find for `any` and says
nothing. The driver therefore has TypeScript check declarations whatever the
tsconfig says, and drops only the errors in files that are no workspace's own
source or declaration, such as an npm package's. The declarations TypeScript
writes are checked where a dependent compiles against them, so those of a
workspace nothing depends on are never checked.

## Consequences

Running Yarn this way is hermetic in exactly one dimension: which Node.js and
which Yarn execute. It is not hermetic in any other sense. Yarn still reads and
writes the project directory, its caches, and the network exactly as it would
outside Bazel, and the rule's own documentation says so.

That is also why the one `yarn_binary` the ruleset itself generates is a tool
run by hand rather than part of a build. Each install's pin repository
declares `pin`, a `yarn_binary` whose entry point starts the pin program with
the selected Yarn beside it. `bazel run @<name>_pin//:pin` asks the registry
with the developer's settings for the checkout, which refreshing a pin file
needs. It runs Yarn in a scratch directory and writes only the pin file to the
checkout. See [Installing a project's
dependencies](dependency-installation.md).

`yarn_run` and `yarn_run_test` make a stronger promise. The project a script
runs in holds only the files of its workspace's target, the extra inputs the
rule names, and the `package.json` files and lockfile described in [What a run
reaches](#what-a-run-reaches). What it writes in the scratch space outside its
declared outputs is discarded.

## Tests that hold this

Analysis tests assert the executable's name and default outputs, that Node.js,
the entry point, the executable itself, and the Bash runfiles library are all in
the runfiles, that the substitution keys are exactly the three expected ones
with correctly quoted values and an absolute interpreter path, that an entry
point's own `data` survives into the launcher's runfiles, and — under a platform
that selects a host-path-only Node.js toolchain — that analysis fails with the
expected message.

Execution tests run the launcher against a probe entry point that echoes what it
received: argument fidelity for spaces, quotes, globs, semicolons, newlines and
empty strings; that the forced environment overrides the caller's; exit-status
propagation; the working-directory rules in both directions; survival of
relative runfiles paths across the directory change; a manifest-only
runfiles lookup; and an entry point finding its own resource through a
relative `RUNFILES_DIR` or `RUNFILES_MANIFEST_FILE`. A separate test drives the real Yarn distribution with fake
`node`, `yarn` and `corepack` on `PATH` that record any use — the recorded
marker never appears, the selected version is printed, a project `yarnPath`
redirect is ignored, and the project files are unchanged.

For package scripts, `tests/run/driver_test.js` covers the scratch project, the
environment and the copying of outputs, `tests/run/plugin_test.js` compares the
plugin with what the pinned Yarn does on its own, and
`tests/integration/run_scripts_test.sh` runs both rules in a consumer.
`tests/integration/run_inputs_test.sh` checks what a run's project holds,
which changes run a script again, and how a test's shards run. For
declarations, `tests/declarations/` runs the driver with each TypeScript version
it is tested with, and `tests/integration/declarations_test.sh` runs the rule in
a consumer.
