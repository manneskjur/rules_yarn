---
type: concept
title: Public API surface
description: What consumers of rules_yarn may depend on — the rules, the yarn module extension, the providers, and the repositories the extension creates — and the load-visibility boundary that keeps everything else internal.
tags: [public-api, starlark, visibility, bzl-library, consumer-contract]
sources:
  - id: openwiki-source-59d9ddc709e90a3c0e34a2d0
    resource: repo://BUILD.bazel
  - id: openwiki-source-9166404a3cbd4408b80101ce
    resource: repo://e2e/smoke/BUILD.bazel
  - id: openwiki-source-e27756e3a61ff66626b48e05
    resource: repo://e2e/smoke/MODULE.bazel
  - id: openwiki-source-d92bdd4d3d554717b6869e2d
    resource: repo://MODULE.bazel
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-a8aba4c9b8a07e5ed3cadfbc
    resource: repo://tests/docs/docs_test.js
  - id: openwiki-source-b24cb6f741eb257166e5a139
    resource: repo://yarn/BUILD.bazel
  - id: openwiki-source-044df30840b4f85a8f7d705c
    resource: repo://yarn/defs.bzl
  - id: openwiki-source-0cac83747c9667016d88977f
    resource: repo://yarn/extensions.bzl
  - id: openwiki-source-e695292453eba6cc722e291e
    resource: repo://yarn/native/BUILD.bazel
  - id: openwiki-source-389aae0621c075486ee3c083
    resource: repo://yarn/private/BUILD.bazel
  - id: openwiki-source-84f28670506832edf86737fb
    resource: repo://yarn/private/declarations/BUILD.bazel
  - id: openwiki-source-e8d8326f8a04a478f4895424
    resource: repo://yarn/private/extensions.bzl
  - id: openwiki-source-5e468f7d2c202d45c6c999ba
    resource: repo://yarn/private/install/BUILD.bazel
  - id: openwiki-source-9e1e67b90ea3e259fedb1f39
    resource: repo://yarn/private/install/node_modules.bzl
  - id: openwiki-source-0d62f35222cb697418b5f7ff
    resource: repo://yarn/private/install/offline_production.bzl
  - id: openwiki-source-f25531ccc0e0de3ac109650a
    resource: repo://yarn/private/install/pin_entry.bzl
  - id: openwiki-source-65e4c1ca2c8f7cc751e096c7
    resource: repo://yarn/private/install/pin_repository.bzl
  - id: openwiki-source-1b45d830246f5a98a2f619fb
    resource: repo://yarn/private/install/platforms.bzl
  - id: openwiki-source-6da6376cacb3a4c5f3725a78
    resource: repo://yarn/private/install/repository.bzl
  - id: openwiki-source-2490af0f0965c82943422ce4
    resource: repo://yarn/private/install/stage.bzl
  - id: openwiki-source-4a8aac35345f6fe313b4b1d6
    resource: repo://yarn/private/native/BUILD.bazel
  - id: openwiki-source-e14eca2d12c6968d1f0b91c9
    resource: repo://yarn/private/native/native.bzl
  - id: openwiki-source-558fc398edf73c4ee97ac834
    resource: repo://yarn/private/posix/BUILD.bazel
  - id: openwiki-source-53eb8da0d208f3804b86fc9e
    resource: repo://yarn/private/posix/posix.bzl
  - id: openwiki-source-77af9b38275467de97821b41
    resource: repo://yarn/private/repositories.bzl
  - id: openwiki-source-d7475435fc09cef72cba8dd5
    resource: repo://yarn/private/run/BUILD.bazel
  - id: openwiki-source-67768b176adf638922c74968
    resource: repo://yarn/private/run/info.bzl
  - id: openwiki-source-16100a98bebfcff7ed1223f3
    resource: repo://yarn/private/run/run.bzl
  - id: openwiki-source-d9081795909674dafc7044aa
    resource: repo://yarn/private/yarn_binary.bzl
  - id: openwiki-source-60f4d0e18953b7fc477fc496
    resource: repo://yarn/providers.bzl
generated: { by: "claude-code", at: "2026-12-28T16:53:52.984Z" }
verified:
  - by: openwiki/0.11.0
    at: 2026-12-28T21:03:46.759Z
---

# Public API surface

The ruleset exposes five rules, one module extension, four providers, and the
repositories the extension creates. Everything else is an implementation
detail, and Bazel's visibility rules enforce most of that boundary.

## The surface

The Bazel module is `parkrevil_rules_yarn`, a user-prefixed name the
registry asked for; the GitHub repository, its release archives and the
project's own prose keep `rules_yarn`. A consumer depends on the module and
loads its files under the module's name.

| Entry point | Symbol | What a consumer does with it |
| --- | --- | --- |
| `@parkrevil_rules_yarn//yarn:defs.bzl` | `yarn_binary` | declares a runnable Yarn target in a `BUILD.bazel` file |
| `@parkrevil_rules_yarn//yarn:defs.bzl` | `yarn_run`, `yarn_run_test` | runs a workspace's `package.json` script as a build action or a test; `placed` gives it a file or directory at a chosen path; `reached_workspaces_only = True` leaves the workspaces its own does not reach out of the run; `shard_args` gives a test's script its shard |
| `@parkrevil_rules_yarn//yarn:defs.bzl` | `yarn_declarations` | type-checks a workspace and gives its TypeScript declarations to the workspaces that depend on it |
| `@parkrevil_rules_yarn//yarn:defs.bzl` | `yarn_production_archive` | builds one `.tar.gz` of the `node_modules` directories for a target platform |
| `@parkrevil_rules_yarn//yarn:defs.bzl` | `yarn_native_build_toolchain` | gives native modules another GNU make, or a platform with musl one that runs there; registered with the type `@parkrevil_rules_yarn//yarn/native:toolchain_type` |
| `@parkrevil_rules_yarn//yarn:extensions.bzl` | `yarn` | declares which Yarn version to fetch (`yarn.distribution`) and which projects to install (`yarn.install`), in `MODULE.bazel` |
| `@parkrevil_rules_yarn//yarn:providers.bzl` | `YarnNodeModulesInfo` | reads an installed tree from a rule of its own |
| `@parkrevil_rules_yarn//yarn:providers.bzl` | `YarnProductionInfo` | reads a workspace's production closure |
| `@parkrevil_rules_yarn//yarn:providers.bzl` | `YarnHoistedInfo` | reads the whole project's hoisted layout |
| `@parkrevil_rules_yarn//yarn:providers.bzl` | `YarnDeclarationsInfo` | reads a workspace's TypeScript declarations |
| a distribution repository | `@yarn` | the label passed to `yarn_binary`'s `yarn` attribute |
| an install repository | `@<name>//:node_modules` | the installed tree as artifacts, carrying `YarnNodeModulesInfo` |
| an install's pin repository | `@<name>_pin//:pin` | the command that writes the pin file, in a repository of its own that depends on no pinned file |
| an install repository | `@<name>//:node_modules/<package>`, `@<name>//:node_modules/@<scope>`, `@<name>//:<workspace>/node_modules/<package>` | one direct dependency's or scope's part of the tree — what it reaches through Yarn's links — carrying `YarnNodeModulesInfo` for that part |
| an install repository | `@<name>//:workspace`, `@<name>//:<workspace>/workspace` | a workspace's own files with what they need; building one needs `sources` |
| an install repository | `@<name>//:production`, `@<name>//:<workspace>/production` | the production closure of a workspace `production` names, carrying `YarnProductionInfo`; `production.bzl` gives the same data while `BUILD` files load |
| an install repository | `@<name>//:store/<package>@<version>-<hash>` | one package's files, as the production and hoisted layouts name them |
| an install repository | `@<name>//:hoisted` | with `hoisted = True`, the hoisted layout, carrying `YarnHoistedInfo` |
| an install repository | `@<name>//:production_inputs` | with `production_cache = True`, what `yarn_production_archive` takes |

By default a script's project has every workspace's `package.json` and the whole
`yarn.lock`. `reached_workspaces_only = True` leaves it those of the workspaces its
own reaches, so that a change to another does not run it again. It is not for a
script that checks the whole project: Yarn's own commands for that are refused,
but a tool that finds the workspaces itself can pass having checked less. The root,
and any workspace whose directory holds another's, has every workspace whatever the
attribute says. See
[What a run reaches](../architecture/launcher-execution.md#what-a-run-reaches).

`yarn.install` reads only the fields of a `package.json` that decide what is
installed, so an edit of `scripts` installs nothing again. One that loads Yarn
plugins of the project reads each file whole, unless `project_manifests` is set;
`manifest_fields` then names further fields the plugins read. See [What installs
again](../architecture/dependency-installation.md#what-installs-again).

A dependency's or scope's target is named after the link Yarn writes for it,
as `rules_js` names its `node_modules/<package>` targets. Its
`YarnNodeModulesInfo` has the install's layout version, 2: `files` holds the part, and
`root` is the `node_modules` directory the link is in, a workspace's for a
workspace's dependency, so a rule that takes `files` as inputs and resolves a
package from `root` works on every target.

When the install names packages in `build`, a target that reaches one is for
Linux on x86_64 or aarch64 alone, and Bazel skips it elsewhere. A consumer's
target that depends on it is skipped too, and needs no mark of its own.

`defs.bzl` and `extensions.bzl` are thin: each loads the private
implementation and rebinds it under a public name. That indirection is the seam — the implementation can
move or change shape inside `yarn/private/` without changing the label a
consumer loads.

`providers.bzl` is different: it defines the providers themselves rather than
rebinding them. A provider's identity is the file that defines it, so a
provider defined in a private file could not be named by a consumer's rule at
all; defining it in the public directory is what makes the installed tree
usable from outside.

The public files carry the consumer-facing documentation. The extension file
documents the `MODULE.bazel` snippets for a distribution and an install; the
rules, the providers and both tag classes carry `doc` strings describing
attributes, repository naming, and the guarantees and non-guarantees of each.

## The boundary

Three mechanisms keep `yarn/private/` private, and they operate at different
layers:

- **Load visibility.** The private `.bzl` files that only the ruleset loads
  declare `visibility` for `//yarn/...`, and those in `yarn/private` itself and
  `run/run.bzl` for `//tests/...` too. Bazel enforces this by default; a package outside those
  patterns that tries to load one fails during loading with a `.bzl` load
  visibility violation, not at analysis or run time. Two are
  narrower: `posix/posix.bzl` may be loaded by its own package only, and
  `native/native.bzl` by its own and `//yarn`. Four files declare none:
  `run/info.bzl`, `install/offline_production.bzl`, `install/platforms.bzl` and
  `install/pin_entry.bzl`. Generated repositories load the first three, and hold a
  copy of the fourth.
  They are private by convention only.
- **Target visibility.** Each `bzl_library` target that backs a public file is
  exposed to `//yarn`. In `yarn/private` those are the extension and
  `yarn_binary`; the latter, and the launcher template, are also visible to
  `//yarn/private/run`, whose test rule writes the same launcher. The
  repository and version libraries declare no visibility at all, so they stay
  private to `//yarn/private`. A few private targets are visible to everyone,
  because rules used in the generated repositories or in a consumer's packages name
  them: the toolchain type in `yarn/private/posix`, and `archive.js`, `build.js`,
  `build.sh`, `copy.js` and `unpack.js` in `yarn/private/install`, which each install
  repository's copy of `node_modules.bzl` names, and the `pin_program`
  filegroup, which each pin repository's copy of `pin_entry.bzl` names. So is
  `project.js`, which `yarn_production_archive` uses. Each ruleset package also has an
  `all_files` filegroup, which the root's `local_repository_files` collects so
  the nested-Bazel tests' child workspace sees the ruleset's files; it is
  visible to this repository's own packages only (`//:__subpackages__`), so a
  consumer cannot depend on it.
- **Package layout.** The public directory contains no implementation, so there
  is nothing in it to depend on accidentally. `yarn/native` holds only labels: the
  toolchain type for native modules and the constraints `:glibc` and `:musl`.

One private file has to be loaded from outside the ruleset: the rule an install
repository instantiates, `node_modules.bzl`, which declares
`visibility("private")`. A generated repository is not a package of the
ruleset, so no load-visibility list could admit it without admitting every
consumer. Instead each install repository holds a copy of the file at its
own root and loads it from its own root package — a load from the same
package, which private visibility allows. A consumer's package loading it is
still refused.

## Dependency description

Each public file has a matching `bzl_library` target declaring its transitive
`.bzl` dependencies — `defs` depends on the private libraries of `yarn_binary`,
the two script rules, the declarations rule and the production archive, `extensions` on the private
extension library, which in turn depends on the repository and version
libraries and on those of the four repository rules an install uses;
`providers` has no dependencies. These targets are publicly visible and exist so downstream
tooling can describe the Starlark dependency graph.

Each also has a `starlark_doc_extract` target — `defs.doc_extract`,
`extensions.doc_extract`, `providers.doc_extract` — on that library, with
`render_main_repo_name` set so labels read `@parkrevil_rules_yarn//...`, the
module's name, as Bazel's documentation of the rule asks for files used from
other repositories.
Extraction loads every file the public file loads, so a library missing a
dependency fails the build. `tests/docs:docs_test` reads the extracted text
protos and requires a non-empty doc string on every rule, extension, tag
class, provider, attribute and field, and a list of names to be present; an
entry of a kind it does not know fails it rather than going unchecked.
Each release archives the binary protos for the registry, which links them
as `docs_url`.

## What is deliberately not public

The version table, the URL template, the repository rules, the module
extension implementation, the rule implementations, the install driver and its
modules, and the launcher template are all internal. A consumer cannot read the supported version list from Starlark or
instantiate the repository rule directly; the supported set is reachable only by
declaring a version and being told whether it is accepted.

## What the consumer has to bring

Two things, and the module says both so a consumer is told rather than left to
find out.

`MODULE.bazel` declares `bazel_compatibility = [">=8.3.0"]`. Below that, Bazel
refuses the module while resolving the graph, naming this ruleset and the
version it needs; without the declaration the same consumer would instead hit
a Starlark error inside a private file of a ruleset they did not write, about
an API they never called. The floor is where `repository_ctx.repo_metadata`
arrives, which the repository rule uses.

A Node.js runtime toolchain, from `rules_nodejs`, has to be registered. The
rule takes the runtime from `@rules_nodejs//nodejs:runtime_toolchain_type` and
fails analysis if the resolved toolchain carries only a host path. `rules_nodejs`
6.7.5 has no digests for Node.js 24.21.0: unless the consumer's lockfile holds
them, it trusts a list it downloads. `node_repositories` pins them (see the README,
"Pinning Node.js"). An install
unpacks its packages with actions on `@rules_nodejs//nodejs:toolchain_type`,
the exec toolchain, and refuses a host-path toolchain the same way.
`yarn_production_archive` also takes `tar.bzl`'s bsdtar toolchain, the
`@tar.bzl//tar/toolchain:type` toolchain type, for which `rules_yarn`
registers nothing of its own. That rule and `yarn_declarations` take a toolchain
that `rules_yarn` registers for Linux and macOS alone, so their actions run on an
execution platform of one of them. A C/C++ toolchain is needed only by an install
that names packages in `build`. It has to run on an execution platform of the
target's operating system and CPU, and build for it. `rules_yarn` registers its
own toolchains that say which platforms those are. The install
repository itself runs before toolchain resolution exists, so it takes Node.js
from the six per-platform repositories `rules_nodejs` creates for its default
toolchain, for Linux, macOS and Windows, which `rules_yarn` names itself.

## Stability consequences

Because the entry point is a rule attribute taking a label — not a toolchain
type — a consumer's `BUILD.bazel` names the distribution explicitly. Changing
that shape would be a breaking change to every consumer, which is the main
reason the public surface is kept this small.
