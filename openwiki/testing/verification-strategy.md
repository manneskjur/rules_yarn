---
type: testing
title: Verification strategy
description: The test layers that hold the ruleset's guarantees — Starlark unit tests over selection, analysis tests over the rule, shell tests that execute the launcher and the real Yarn CLI, Node.js tests of the install driver's programs, consumer modules that use only the public API, nested-Bazel tests that install from a local registry in a hostile host, and a test of the Yarn behavior the install's design rests on.
tags: [testing, rules-testing, analysis-test, sh-test, e2e]
sources:
  - id: openwiki-source-a4bd6b79c62e34a3dbb09576
    resource: repo://.bazelignore
  - id: openwiki-source-61e437e4689f6b29dc54938b
    resource: repo://.bazelrc
  - id: openwiki-source-a996efa61d56b86aea305719
    resource: repo://.bcr/presubmit.yml
  - id: openwiki-source-164e2da859b5277df81c7d94
    resource: repo://.github/workflows/ci.yml
  - id: openwiki-source-59d9ddc709e90a3c0e34a2d0
    resource: repo://BUILD.bazel
  - id: openwiki-source-6baa3bd517a8e6434ec03836
    resource: repo://e2e/install/BUILD.bazel
  - id: openwiki-source-bdd807df48d34cb61bbd3120
    resource: repo://e2e/install/packages/app/BUILD.bazel
  - id: openwiki-source-15239656e72a98e2bd60826d
    resource: repo://e2e/install/packages/lib/BUILD.bazel
  - id: openwiki-source-9166404a3cbd4408b80101ce
    resource: repo://e2e/smoke/BUILD.bazel
  - id: openwiki-source-bf3f205da02e00511cb718fc
    resource: repo://e2e/smoke/host_tool.sh
  - id: openwiki-source-30a0b6b2b81e4795cac4f928
    resource: repo://e2e/smoke/yarn_version_test.sh
  - id: openwiki-source-60333732fb171617af73e98d
    resource: repo://openspec/changes/archive/2026-10-05-install-yarn-dependencies/design.md
  - id: openwiki-source-8fb8a65196be59b25e803b94
    resource: repo://openspec/changes/archive/2026-10-05-install-yarn-dependencies/tasks.md
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-01bd775b2b199eca72dcc70e
    resource: repo://tests/bcr/.bazelrc
  - id: openwiki-source-fc991def903a3901c3cc2810
    resource: repo://tests/bcr/BUILD.bazel
  - id: openwiki-source-9396675ac7636781156cad60
    resource: repo://tests/bcr/MODULE.bazel
  - id: openwiki-source-1f6f483145083e8eca432804
    resource: repo://tests/declarations/BUILD.bazel
  - id: openwiki-source-a8aba4c9b8a07e5ed3cadfbc
    resource: repo://tests/docs/docs_test.js
  - id: openwiki-source-42fff598a74b8a8cf6e6de47
    resource: repo://tests/extensions/extensions_tests.bzl
  - id: openwiki-source-cbb7c78690cd64711a0bd498
    resource: repo://tests/fixture_registry/harness.sh
  - id: openwiki-source-a3ee418333a604db151c54f7
    resource: repo://tests/host_parity/.bazelrc
  - id: openwiki-source-daa708651d889b0f3f9b9631
    resource: repo://tests/host_parity/digest.sh
  - id: openwiki-source-225340f64cde50bf1db88e14
    resource: repo://tests/install/BUILD.bazel
  - id: openwiki-source-f45ade4089a2193f7ab45fab
    resource: repo://tests/install/builds_test.js
  - id: openwiki-source-9189a0ecf1f169f2a3556704
    resource: repo://tests/install/hoisted_test.js
  - id: openwiki-source-e2f407b8e02db47e00a29b1f
    resource: repo://tests/install/layout_test.js
  - id: openwiki-source-515ecb9fb76cac4da668ba48
    resource: repo://tests/install/node_test.sh
  - id: openwiki-source-5acd8082cf092648ed8281d5
    resource: repo://tests/install/offline_production_test.js
  - id: openwiki-source-35bcb6a38aebd8c48a15fbfe
    resource: repo://tests/install/plugin_test.js
  - id: openwiki-source-1340e180358c3a9c414f3567
    resource: repo://tests/install/production_test.js
  - id: openwiki-source-eaed2efce41053a555a6b9ea
    resource: repo://tests/install/project_plugins_test.js
  - id: openwiki-source-9ea1fb1e42e83add0e03a255
    resource: repo://tests/install/project_test.js
  - id: openwiki-source-26a30fe0485aa854da9234af
    resource: repo://tests/install/tar_reader_test.js
  - id: openwiki-source-877345eba14b0e69dd891fa0
    resource: repo://tests/install/unpack_yarn_test.js
  - id: openwiki-source-de9ac9bca103f5df1400a559
    resource: repo://tests/install/watched_test.js
  - id: openwiki-source-53b66d1561a1f14e64157673
    resource: repo://tests/install/workspaces_test.js
  - id: openwiki-source-6f81bc5575accb64cf886747
    resource: repo://tests/install/yarn_behavior_test.sh
  - id: openwiki-source-ca84f08526069556e5f272aa
    resource: repo://tests/install/yarnrc_yarn_test.js
  - id: openwiki-source-7a36e9ae4f91db8a758dff60
    resource: repo://tests/install/zip_worker_test.js
  - id: openwiki-source-dbc74d28193fcb310b3e1626
    resource: repo://tests/integration/BUILD.bazel
  - id: openwiki-source-93582a2f2259eee3ad262a36
    resource: repo://tests/integration/consumer.sh
  - id: openwiki-source-25f63b030c3f0e2fac6bb9a3
    resource: repo://tests/integration/declarations_test.sh
  - id: openwiki-source-d38c9b970d1bda57d9bd1209
    resource: repo://tests/integration/fixtures/cycle_probe.js
  - id: openwiki-source-bfe00a88896432bdfb87d372
    resource: repo://tests/integration/install_consumer/MODULE.bazel
  - id: openwiki-source-0ecae0a713b810a3bd4ff8b3
    resource: repo://tests/integration/install_tarballs_test.sh
  - id: openwiki-source-24cd100d0b69e38c82893ab4
    resource: repo://tests/integration/install_targets_test.sh
  - id: openwiki-source-49a391a9f27e7d5865bc3a73
    resource: repo://tests/integration/nested_downloads_test.sh
  - id: openwiki-source-2786bbb2f5598011b27e9081
    resource: repo://tests/launcher/BUILD.bazel
  - id: openwiki-source-8de250de58da6ab4a8a00c9f
    resource: repo://tests/launcher/host_tool.sh
  - id: openwiki-source-8a52f3cc97aa21919ea82129
    resource: repo://tests/launcher/launcher_test.sh
  - id: openwiki-source-d066155d67929b81ea0f151f
    resource: repo://tests/launcher/yarn_cli_test.sh
  - id: openwiki-source-26c30b7d6e8e08696306b1d2
    resource: repo://tests/launcher/yarn_offline_test.sh
  - id: openwiki-source-ca621fdd9c1fe509f3bed92e
    resource: repo://tests/repositories/repositories_tests.bzl
  - id: openwiki-source-8c5a4ac6ba56a45c4b4050fd
    resource: repo://tests/run/driver_test.js
  - id: openwiki-source-6ddb72d7945fe968c53adefe
    resource: repo://tests/run/plugin_test.js
  - id: openwiki-source-8128c9332cc7d75bca4dc18e
    resource: repo://tests/yarn_binary/BUILD.bazel
  - id: openwiki-source-eb3dcfac0b874f311a6353ac
    resource: repo://tests/yarn_binary/yarn_binary_tests.bzl
  - id: openwiki-source-b556aad9e4bffdbb4dc7c367
    resource: repo://tools/hooks/fixtures/failing_tool.sh
  - id: openwiki-source-f62aa9ed7021af1727946d31
    resource: repo://tools/hooks/openwiki_staleness_test.sh
  - id: openwiki-source-c344118095552b0e155044aa
    resource: repo://tools/hooks/protect_generated_test.sh
  - id: openwiki-source-e8d8326f8a04a478f4895424
    resource: repo://yarn/private/extensions.bzl
generated: { by: "claude-code", at: "2026-12-28T21:59:14.152Z" }
verified:
  - by: openwiki/0.11.0
    at: 2026-12-28T21:59:14.152Z
---

# Verification strategy

Each guarantee the ruleset makes is held by the cheapest layer that can actually
observe it. The layers differ in what they can see, so they are not
interchangeable.

## Layer 1 — Starlark unit tests over selection

Version selection is a pure function of the module graph, so it is tested as
one. `select_distributions` takes its failure handler as a parameter, and the
tests pass a list's `append` in place of `fail`, which makes every rejection
path observable: the returned value, and the exact message, without aborting
the test.

The module graph itself is faked with plain structs mirroring the shape Bazel
supplies — `is_root`, `name`, `version`, and `tags.distribution` and
`tags.install`. This is what
lets the suite cover orderings that would otherwise require building real module
graphs: root versus dependency, near dependency versus far one, duplicate
declarations, and declarations that lost and therefore escape validation. Install
selection is tested the same way: a root install selected, and refused in a
dependency, under a repeated name, under a distribution's name, naming an
unknown distribution, or with its pin repository's name taken.

The report the extension gives Bazel is tested the same way, with a fake
`module_ctx` whose `is_dev_dependency` reads a flag off the tag: a regular
declaration, a development-only one, the same repository declared both ways, a
declaration by a dependency rather than the root, one naming a repository the
extension did not create, and a duplicate.

The repository rule is tested the same way too, against a mock context that
records each call, so the suite can assert call order and exact arguments
rather than inspecting a fetched directory.

## Layer 2 — analysis tests over the rule

`yarn_binary` is examined without executing anything: the declared executable,
the default outputs, the runfiles contents, and the template action's
substitution keys and values. One test asserts the launcher's runfiles contain
the Bash runfiles library; another builds an entry point that is a `filegroup`
with `data` and asserts the resource reaches the launcher's runfiles.

The host-path rejection is tested by configuration rather than by mocking: the
package defines a constraint, a platform carrying it, and a Node.js toolchain
that names only a host path. The analysis test requests that platform and
asserts the expected analysis failure. The toolchain is registered as a
development dependency of the root module, so it never affects a consumer.

## Layer 3 — executing the launcher

Behavior that only exists at run time is tested by running the launcher.

A probe entry point stands in for Yarn and reports what it received. Against it
the suite checks argument fidelity for spaces, quotes, globs, semicolons,
newlines and empty strings; that the launcher's forced environment overrides the
caller's; exit-status propagation; the working-directory rule in both directions;
that relative runfiles paths survive the directory change, for the launcher and
for an entry point that finds its own files; and a manifest-only
runfiles lookup performed with the runfiles directory removed from the
environment.

A second test drives the real Yarn distribution. It copies a checked-in
stand-in, `host_tool.sh`, onto `PATH` as `node`, `yarn` and `corepack`; the
stand-in records any invocation and exits non-zero, and the test asserts the
selected version is printed and the marker file never appears — the direct
evidence that no host tool participates. It also copies a checked-in project
whose configuration redirects Yarn to a script of its own and asserts both
that the redirect is ignored and that the project files are unchanged
afterwards. Neither test writes a script: AGENTS.md keeps the launcher
template the only generated one.

## Layer 3a — the one thing only a blocked network can show

That Yarn needs no network for `--version` cannot be shown by running it where
the network is there. So it is its own target, `yarn_offline_test`, in both
consumer-facing roots: tagged `block-network`, it first asserts the network
really is unreachable and fails if it is not, then runs `--version` and checks
the project is unchanged.

Nothing else depends on that tag. The tests above assert things that hold
whether or not the sandbox blocks anything, and they used to share a target
with this assertion — so one unavailable capability took three unrelated
checks down with it. Separating them means a run that cannot block the network
loses exactly the one check it cannot make.

## Layer 3b — the install driver's programs

`yarn.install` does most of its work in Node.js programs that a repository rule
runs, which no Starlark test can execute. Each has a test file under
`tests/install/`, run by `node_test.sh` with Node's built-in runner on the
Bazel-managed Node.js, and given what it needs as `NAME=<runfiles path>`
arguments: js-yaml, fetched by integrity as the driver gets it, the pinned
Yarn, its converter, or the host's bsdtar from `tar.bzl`.

| Test | What it holds |
| --- | --- |
| `archive_test` | the archive format: round trips, byte-identical packing regardless of listing order, refused links, malformed archives, name collisions |
| `check_test` | the lockfile, project and pin checks, one refusal at a time; which packages a host installs, a patch's source included; which of them get a stand-in, and why an install reads them all; checksums of another cache key; and the tarball paths Yarn requests |
| `plugin_test` | what rules_yarn's Yarn plugin reports of an install — packages, links, platforms, builds — and the link check, on and off; the workspaces each workspace reaches, and the lockfile written for its runs, which is the one Yarn writes and Yarn takes unchanged; the settings Yarn reports, and the stand-ins in its cache |
| `workspaces_test` | the workspaces Yarn finds in a checkout, read without its configuration, and the refusals |
| `project_test` | the fields an install keeps of a `package.json`, and the same bytes after an edit of any other |
| `pin_test` | which pins the pin target keeps: those of exactly one resolution, never between a registry package and an alias, a patched package or one of a URL or git; none that is malformed or may carry a credential, each named with why and never the credential; the pin file replaced whole or left as it was |
| `project_plugins_test` | which project plugins are loaded or refused, requests answered only from pinned files, and what the pin target records and redacts, a secret setting's value being seen however a URL or a message escapes it |
| `build_start_test` | `build.sh` handing Node.js its arguments and status, and, where Node.js does not start, naming musl as the likely cause and its constraint; `build.js` naming them for the pinned make that does not run, and not for a consumer's |
| `builds_test` | which packages node-gyp may build, and each refusal; a build run on another platform than the one it is for refused before node-gyp runs |
| `production_test` | a production closure derived from Yarn's records and matched to the install's packages, and each refusal |
| `hoisted_test` | the hoisted layout, its refusals, its content digests and its listing |
| `offline_production_test` | an archive's contents, its bytes being the same each time, no scripts run, how many cache files are read at a time, and what fails it, a cache file that is not the one locked among them |
| `layout_test` | links and `.bin` entries derived from what the plugin reports, compared with the links Yarn itself wrote for captured projects; each direct dependency's store packages and `.bin` entries, through cycles, scopes and workspaces; a link a target name cannot hold refused |
| `yarnrc_test` | which settings are carried, a limit on Yarn's work left out when the environment sets it, and the YAML cases reviews found, each stating what Yarn reads |
| `yarnrc_yarn_test` | the pinned Yarn's own effective configuration: the same carried values from the project's file and from the file the driver writes |
| `driver_test` | errors reported instead of thrown, a Yarn ended by a signal reported with the signal, the settings the install fixes, a filled cache, a damaged or missing stand-in, a wrong tarball and a changed `yarn.lock`, the host an install is for and when it may be reused, the time an install took by phase, and paths kept out of messages |
| `unpack_test` | a package written from the zip its checksum names, at each compression level; one that does not match writing nothing; without a checksum, each way a tarball can be cut short or broken refused; a converter that does not answer; links, colliding names, paths outside the package and a zip that does not account for every entry refused |
| `unpack_yarn_test` | a corpus of tarballs, some of odd shapes, that the pinned Yarn installs: each checksum holds and each tree is Yarn's; and those neither installs |
| `tar_reader_test` | the check that a tarball is whole against Yarn's own tar reader, on odd headers and on generated archives |
| `zip_worker_test` | the converter from `@yarnpkg/core` being the program inside `yarn.js` |
| `standins_test` | which changes of `yarn.lock` an install may leave; Yarn's `yarn.lock` differing from the project's in their checksums alone; a stand-in's checksum found in what is handed on; the checksum each package is given; a link step that failed on colliding names explained |
| `watched_test` | the repository rule watching every module the driver loads; the pin target and the archive action given every module their programs load |

The lockfile and project checks run inside Yarn, so `check_test` runs the
pinned Yarn. The driver, plugin, workspace, project plugin and offline archive
tests run it too. `production_test`, `hoisted_test`, `layout_test` and
`builds_test` do not: they work on trees and records the test makes or that were
captured from Yarn. The ruleset
reads the project's `.yarnrc.yml` on its own, through a port of Yarn's YAML
reading, and `yarnrc_yarn_test` holds that to Yarn: it runs `yarn config get`
for each carried setting and each of the install's own settings, with the driver's own files
and environment, and compares what Yarn reports for the project's file with
what it reports for the files the driver writes. A failing Yarn run never
counts as agreement, and each case states what Yarn should make of it. For
the documents Yarn fails on, it requires Yarn to fail on the carried part read
alone, which is the check the driver makes at every install.

`refusal_test`, in Starlark, checks what a refused install's message holds,
leaves out and points to, and the reason taken from a driver that failed.

`tests/run/` does the same for package scripts. `driver_test` covers the scratch
project, the environment and the outputs. `plugin_test` runs scripts through the
pinned Yarn, with and without the ruleset's plugin, and requires the same
environment, binaries, arguments, output and status. `run_test`, in Starlark,
checks which workspace a path is in, where names differ in case too.

`tests/declarations/` covers `yarn_declarations`. `manifest_test` checks what a
dependent is given of a `package.json`. `declarations_test` checks the driver's
parts: the configuration, the names in a declaration, and the refusals, an
import of a workspace that only a dependency brings among them. A
`compile_<version>_test` for each of TypeScript 4.9.5, 5.6.3, 5.9.3, 6.0.3 and
7.1.2 compiles with that release, in each module mode it has.

`tests/install:yarn_behavior_test` measures Yarn rather than the ruleset: the
seven things Yarn does on its own that the install's design rests on — the
cache key it writes, what `yarn npm info` answers for a missing version, a
project's plugin loaded, a plugin named under a given rc name above the
project loaded, a per-host proxy outliving `enableNetwork: false`, the
architecture sets refused through the environment, and an install from the
host's global cache with the registry refusing everything. It runs the pinned
Yarn through a `yarn_binary` launcher, as `bazel run` would in a consumer, in a
project under the hostile host described below, and needs no Bazel of its own.

`tests/docs:docs_test`, on the same runner, reads the text protos Bazel's
`starlark_doc_extract` extracts from the three public `.bzl` files and requires
a non-empty doc string on every rule, extension, tag class, provider,
attribute and field, and a list of names to be present, and fails on an
entry of a kind it does not know; it compares nothing else, since the rule's
output is not stable across Bazel versions. It failed with one field's doc
string emptied.

## Layer 4 — the consumer modules

Consumption through a module boundary cannot be observed from inside the module
being consumed, so there are modules outside it. There are four, because they
answer different questions.

`e2e/smoke` depends on the ruleset the way a consumer does, uses only the
public API, and pins a lockfile under `--lockfile_mode=error`. It checks one
configuration thoroughly.

`e2e/install` installs a real project with `yarn.install`: a patched package
through `resolutions`, Yarn's built-in TypeScript patch, a package with
platform-specific binaries that asks to be built, two workspaces with a React
peer dependency, and a `packageExtensions` entry. Its tests check the installed
tree from runfiles — versions, the patch applied, peers, the host's platform
package only, no build script run, workspaces kept apart — then again in a
sandbox that blocks the network, and run an action that finds a package
through `YarnNodeModulesInfo`'s root. Each assertion was shown failing on a
deliberately broken copy of the tree. Three more tests take only one direct
dependency's target — the patched `is-number`, a workspace's peer-dependency
instance of `react-dom`, and `typescript` with its `.bin/tsc` — and check that
their runfiles hold exactly the store packages it reaches, and a provider test
resolves a workspace's `is-number` through its target's root; they failed
with the whole tree in place of the part, and with the install's root in
place of the workspace's.

Other tests there check that the targets of two workspaces hold exactly the
packages and directories they reach, type-check the project with a root script
through `yarn_run_test`, check that a script of the root and one of
`packages/lib` see every workspace, run a root script that finds another
workspace's build output where `placed` put it, load a workspace's production dependencies from a copy
of its closure, and, on Linux, load a native module Bazel built.
`yarn_production_archive` is built there too, and one workspace's declarations
from another's.

`tests/bcr` is what the Bazel Central Registry's presubmit runs. It keeps no
lockfile, because that presubmit resolves it under several Bazel versions. It
is deliberately minimal — build a Yarn target through the public API and run
it — since its job is to show the published module works as a dependency, not
to re-run this suite.

`tests/host_parity` is the project CI installs on each host. Its `digest.sh`
writes a digest of every file of the install and of the command and inputs of
each action for Linux, so that a difference between hosts names the file or the
action. It does so for a build with `--cpu` and for one with
`--experimental_platform_in_output_dir`, the two flags the README offers to keep the
host's CPU out of the output directory's name. Actions that make a runfiles tree
on the host are left out. It shows
that a build started on Windows asks for the actions Linux asks for. CI has no
remote executor; the README records one run from Windows and from Linux on one.

The repository root excludes all four from its own package discovery through
`.bazelignore`, so each is built and tested by its own invocation in its own
directory rather than being swept into `//...`. The floor job runs `e2e/smoke`
and `e2e/install` again under the oldest Bazel `MODULE.bazel` accepts — the
folders-by-Bazel-version arrangement of bazel-contrib's reusable test workflow.

The unit tests of what the drivers do only on Windows pass them that platform, so
they run on every host; the Windows runners of CI run the drivers themselves.

## Layer 5 — what only a fresh consumer in a hostile host can show

Fetching, pinning, refetching and isolation from the host cannot be shown
from inside a module that has already fetched. The tests in
`tests/integration/` each run a Bazel of their own, inside the test, on a
fresh copy of a consumer, the child workspace `install_consumer/`. That
Bazel is the 9.2.0 binary `MODULE.bazel` pins by digest, not one found on the
host (see Version pinning). Fourteen tests — `install_builds`, `install_checksums`, `install_defaults`,
`install_discovery`, `install_pin_file`, `install_plugins`, `install_projection`, `install_refusals`,
`install_reproducible`, `install_standins`, `nested_downloads`, `production_archive`,
`run_inputs` and `store_paths` — run again under Bazel 8.3.0,
because what they show rests on Bazel behavior that differs between versions,
is experimental, or, for `install_builds`, is not documented, and because nothing
but what `install_checksums` tests checks most packages. The layout follows `rules_bazel_integration_test`'s
pattern without that module as a dependency:

- the child is in `--deleted_packages`, so the root's `//...` does not load
  it, and its files are globbed as the tests' data;
- the root's `local_repository_files` gathers each ruleset package's
  `all_files`, so the child's `local_path_override(path = "../../..")` finds
  the ruleset in the copy;
- each test is tagged with the CPU and memory it was measured to use (`NEEDS`),
  so Bazel runs as many at once as the host has room for, and `consumer.sh`
  holds the test's own Bazel to the same amounts;
- the tests are `manual`, and the
  `integration_tests` suite, made from the lists the tests are made from, is `manual` too, so neither the
  root's `//...` nor the release workflow runs them. CI runs the suite;
- ten of them — `declarations_test`, `hoisted_test`, `install_checksums_test`, `install_projection_test`, `install_targets_test`,
  `production_archive_test`, `production_test`, `run_inputs_test`,
  `run_scripts_test` and `store_paths_test` — are
  also `no-sandbox`, because their cases run actions in the nested Bazel's own
  sandbox, and on macOS a sandbox does not nest: inside the outer
  `darwin-sandbox`, the nested Bazel registered no `darwin-sandbox` strategy at
  all (CI run 44596357423). `install_checksums_bazel_8_test`, `install_projection_bazel_8_test`,
  `production_archive_bazel_8_test`, `run_inputs_bazel_8_test` and `store_paths_bazel_8_test`, the same tests under Bazel 8.3.0, are `no-sandbox`
  too. The others keep the outer sandbox. None is `block-network`: under it, the
  macOS 26 runner refused the nested Bazel's downloads from `127.0.0.1`.

What a nested Bazel needs from other hosts — modules, Node.js, toolchains — is
downloaded once, by the Bazel that runs the tests, from a generated list of URLs
and digests (see Version pinning). `consumer.sh` gives it to each nested Bazel as
a `file:` registry and `--distdir` directories, and rewrites every URL that is
not on `127.0.0.1` to a closed port there. So a download the list lacks fails at
once, naming its URL. That holds Bazel's downloader alone, not another program a
test runs. Each test still starts with an empty repository cache.

Each test copies the runfiles tree's `_main` into a `mktemp` directory under
`$TMPDIR` and works there, never in the runfiles, whose links lead into the
source tree. Bazel gives a test its own `$TMPDIR`: on macOS the user's, under
`/var/folders`, and `/tmp` where none is set, as on Linux. The directory is not
under `/tmp` on macOS, which a Mac may empty while a test runs, nor under
`$TEST_TMPDIR`, by default under the user's home: Yarn run on its own
reads a `.yarnrc.yml` in every directory above its project. Before planting
anything, `harness.sh` stops the test if any directory above the scratch
directory still holds one, or a file under the install's former configuration name. The nested Bazel runs under `env -i`, with
`--nosystem_rc --nohome_rc` and an output root in the scratch directory.

`tests/fixture_registry/fixture_registry.js` serves fixture packages it builds
in memory — a scoped one, platform packages, one whose tarball holds a link —
so no case depends on a public registry. For `declarations_test` it also serves
TypeScript 5.6.3's published tarball, which Bazel fetches by the integrity in
`MODULE.bazel`. The host is hostile: the nested
Bazel's home, the directory above its output root and the output root itself
each hold a `.yarnrc.yml` pointing the registry at a closed port, and a file
under the install's former configuration name that loads a marker plugin.
Every test ends with the case that the marker was never left.

The tests ask Bazel for the install repository's canonical name with
`bazel mod dump_repo_mapping ''`, because the format is not an API, and use
it to find the installed tree. Every
Bazel command whose failure stops a test keeps its output in a log that
`fail_with` prints in full; locking, pinning and building record which log
they wrote, so when a chain of them stops, the failing step's log is printed.

| Test | Cases |
| --- | --- |
| `install_fetching_test` | the first pin; the host's platform package only, under the planted configuration; a scoped package; nothing changed installs nothing; a lockfile change and a pin-only change install again; a new version is installed; named architectures |
| `install_checksums_test` | one digit of a checksum in `yarn.lock` changed, for each way a package is used: plain, with a peer, used for its `.bin` link alone, in an archive, patched, named in `build`, and for one platform; checksums of another cache key and another compression level; one that is missing, and one Yarn leaves behind |
| `install_standins_test` | the same install repository, file for file, from stand-ins and from every package's own files; what each install downloads, and why one downloads everything |
| `install_tarballs_test` | plain packages unpacked at build time with no archive kept; eight tarballs shaped the way some registry tarballs are — directories without an execute bit, a mode-0000 file, a hard link, a contiguous file, an absolute path, a `./package/` prefix, a `..` entry, a FIFO — each giving Yarn's tree; names differing only by case refused on every file system, and a patch that deletes one; what the install downloaded and the time it took, in the log and in no file |
| `install_targets_test` | building one dependency's target builds only its package's directory; a cycle held whole by one package's target; a scope's target holding both its packages; a dependency cycle and a file named `col:on.js` used from an action in the host's own sandbox; a target that holds a package left out for its target platform failing, for a platform not named, one named without a libc, one with no `os` or no `cpu`, and one a package is left out of with another, and what holds none building |
| `install_refusals_test` | integrity, checksum, unreadable-configuration, out-of-date-lockfile and link refusals; a limit on Yarn's work from an environment variable left out, and said so; stale pins, by one target and by several: the message short, the whole of it printed once, no "no such target", `bazel query`, the pin target and a target that does not need the install still working, and the command it gives mending them; `packageExtensions` and the immutable install; a changed checksum on a patched entry; a patch outside the project |
| `install_pin_file_test` | a malformed and a missing pin file repaired through `:pin`; which packages `:pin` asks the registry for after each kind of change and after a merge that conflicts, writing what `--all` writes, byte for byte; a wrong pin kept, refused by the install and mended by `--all`; the lockfile's checksum being the digest of Yarn's cache archive, not of the tarball the pin records; the pin target run from a copy of its runfiles; a temporary directory inside the checkout, or below another configuration file, refused |
| `install_host_test` | a poisoned `node`, `yarn` and `corepack` first on the `PATH` repository rules see; the host home, its Yarn global folder included, unchanged in content and metadata; a plugin outside the project refused and not loaded, and a project proxy seeing nothing |
| `install_downloader_test` | a cold fetch from the repository cache with the registry blocked; credentials from a credential helper and from `.netrc` |
| `nested_downloads_test` | modules and Node.js from what the test was given; a file on `127.0.0.1` downloaded; a file and a module the list lacks refused at once, by name |
| `install_defaults_test` | the lockfile, pin file, settings and patches found with only `package_json` named; each one missing, and the edits that install again; settings files above the project, with and without `yarnrc`; an archive of an install without `production_cache` |
| `install_discovery_test` | the workspaces found; which edits fetch again and which do not, across the forms of `workspaces` patterns; symbolic links and patterns outside the project refused |
| `install_projection_test` | what an edit of a `package.json` runs again: a script its own run alone, a field that decides the install the install and every archive; `manifest_fields`, and a `package.json` in `plugin_inputs`; a plugin reading a field in the install, the pin target and the archives, by default and with `project_manifests` |
| `install_workspaces_test` | a workspace's target: what it holds, workspaces that depend on each other, an edit copying only that workspace again; refused sources |
| `install_plugins_test` | project plugins off by default; local and external ones enabled; requests answered from pinned files; stale and missing pins |
| `install_builds_test` | the refusals of `build`; for a platform no package is built for, each target that reaches a named package skipped and the others built; where a build cannot run, each target that holds a named package failing with the reason and the others building, a Linux executor with no Python toolchain included, also after a macOS one that has it; node-gyp's action on a Linux execution platform registered after others; the pinned GNU make taken, with nothing that builds one, and a consumer's taken for it; an executor of musl refused, and used with a toolchain of its own; on Linux, native modules built with Bazel's Python, make and C/C++ toolchain, and a make that does not run named |
| `install_reproducible_test` | byte-identical install repositories in two output bases and at two project paths, naming no path; a successful install reused from the contents cache, a failed one not kept |
| `production_test`, `production_refusals_test` | a closure compared with Yarn's own run; no install script run, a workspace's own or a package's; `production.bzl` agreeing with the provider; each refusal |
| `production_archive_test` | one target built for three platforms; no source or tarball among its inputs; a patched package's original made as `yarn.lock` records it; no package extracted again after the tree; the same bytes in a second output base; the refusals |
| `hoisted_test` | the hoisted layout compared with Yarn's own install; the same listing from two fetches; the refusals |
| `run_scripts_test` | scripts run as actions and as tests: their environment, what they resolve, inputs at the paths `placed` names, the test protocol, results taken from the cache in another compilation mode, and the refusals |
| `run_inputs_test` | which workspaces and lockfile entries a run's project holds, with and without `reached_workspaces_only` and for a workspace that holds others; that Yarn's whole-project commands see every workspace by default and are refused with it; which actions a change to another workspace, to a dependency or to the set of workspaces executes again; the refusal of an input at the `package.json` of a workspace the run leaves out; a test's shards, each with its part of the test files, and the whole test when Bazel does not shard it |
| `store_paths_test` | where each package is, and which one stays at `<key>/package`; `require-in-the-middle` patching a file inside a package; a package that asks for itself, or for another version of itself; peers and patches; an undeclared dependency not found |
| `declarations_test` | a chain of workspaces compiled each from its dependencies' declarations; which edits compile a dependent again; the same bytes in another output base and compilation mode; imports that must not resolve — a workspace `deps` leaves out, an npm package only another workspace names, and a workspace the importer's `package.json` does not name, in `deps` or not — and one the root names, which does; the refusals |

The cycle case names the host's sandbox —
`linux-sandbox` or `darwin-sandbox` — because `sandboxed` would fall back to
processwrapper-sandbox where the real one cannot run; its program is the
checked-in `tests/integration/fixtures/cycle_probe.js`. Executables the tests
put in the host's way are checked-in fixtures, copied rather than written.

The first of these cases were once one script,
`tools/ci/install_scenarios.sh`, whose thirty-nine cases ran in sequence on one
consumer. They were split by concern so
that each test starts from its own consumer and fails alone, and each test was
shown to fail with one thing it checks broken in the ruleset or a fixture. The
change's task list records each break and its output.

A measurement, not a test, sits beside them: a 717-entry project installed and
used, recorded in the install change's task list with its times and sizes.

## On top: what runs without being asked

`.github/workflows/ci.yml` runs on every push and pull request:

- **build and test** — the root, `e2e/smoke`, `e2e/install`, `tests/bcr` and the
  nested-Bazel suite, on Linux and macOS. This is where the platform claim stops being a claim.
- **oldest supported Bazel** — reads the floor from `bazel_compatibility` in
  `MODULE.bazel` and exports it as `USE_BAZEL_VERSION`. Under it, `e2e/smoke`
  and `e2e/install` are tested with the lock off, as a consumer resolving from
  scratch would, leaving out the `block-network` tests, which need the sandbox
  adjustment the build-and-test job makes. `e2e/smoke`'s Yarn target is also
  run with `bazel run`, the one way into the launcher's
  `BUILD_WORKING_DIRECTORY` branch, and must report the version the module
  asks for; the step runs under `bash` with `pipefail`, so a failed run fails
  it. The repository's own roots cannot be tested at the floor as they are:
  their lockfiles are written by a newer Bazel and set `--lockfile_mode=error`.
- **install on each host** — `tests/host_parity` installed, its packages unpacked
  and a package script run on Linux, macOS, Windows x86-64 and Windows ARM64,
  and a `yarn_run_test` run and declarations made on the two that are not Windows.
  On the two that are, building the declarations must fail, saying where they run.
  Linux makes an archive. The others, which the install has no `esbuild` for, must
  be refused the one workspace that depends on it, and build that workspace's tree
  with `--platforms` naming Linux. On Windows x86-64
  Bazel 8.6.0 builds it too, and Bazel 8.5.1 has to be refused by name.
- **the same install from every host** — the digests of those four, which have to
  be equal.
- **next release** — `smlx/ccv` with `write-tag: false`, which writes to the
  job summary the version `tag.yaml` would give the next release, so a change
  in how commits are written shows before the schedule acts on it.
- **checks** — the pre-commit hooks, which cover Buildifier, `actionlint` over
  every workflow, the file-hygiene hooks and `openspec validate --all
  --strict`; the contract tables of both
  harness hooks, the generated-file guard's and the wiki staleness gate's; the
  staleness gate itself; and `release_prep.sh` run under a tag of its own,
  requiring the release notes, the source archive, the documentation archive
  with each public file's binary proto, and a `docs_url` naming it.

The two contract tables are the layer for code that has no Bazel target. Both
hooks are shell scripts the harness runs, not things the build produces, so
each has a plain test script naming every decision it is supposed to make, in
both cases mostly refusals, because for a guard the dangerous mistake is
clearing something it never checked. The guard's table runs it too against a
`PATH` whose `realpath` lacks GNU's `-m`, as macOS's does, and in a repository
reached through a symlink, so what only a Mac would show fails on every host.
The staleness gate's table also injects failures into the commands the gate depends on, so a command that does its work and
then fails is shown to be a refusal rather than a pass; the failing command
is a checked-in wrapper, `tools/hooks/fixtures/failing_tool.sh`, told the
real tool and one of four named moments to fail at.

The first run of this workflow found two defects no local run could have:
a GNU-only `find` flag the macOS runner rejected, and a Linux runner where
Bazel fell back to a sandbox that does not honour `block-network`.
