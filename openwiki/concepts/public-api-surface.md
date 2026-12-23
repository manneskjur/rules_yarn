---
type: concept
title: Public API surface
description: What consumers of rules_yarn may depend on — the yarn_binary rule, the yarn module extension, and the repository they produce — and the load-visibility boundary that keeps everything else internal.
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
  - id: openwiki-source-82caa9f3eab4a43e183311bb
    resource: repo://tests/docs/BUILD.bazel
  - id: openwiki-source-a8aba4c9b8a07e5ed3cadfbc
    resource: repo://tests/docs/docs_test.js
  - id: openwiki-source-b24cb6f741eb257166e5a139
    resource: repo://yarn/BUILD.bazel
  - id: openwiki-source-044df30840b4f85a8f7d705c
    resource: repo://yarn/defs.bzl
  - id: openwiki-source-0cac83747c9667016d88977f
    resource: repo://yarn/extensions.bzl
  - id: openwiki-source-389aae0621c075486ee3c083
    resource: repo://yarn/private/BUILD.bazel
  - id: openwiki-source-e8d8326f8a04a478f4895424
    resource: repo://yarn/private/extensions.bzl
  - id: openwiki-source-5e468f7d2c202d45c6c999ba
    resource: repo://yarn/private/install/BUILD.bazel
  - id: openwiki-source-9e1e67b90ea3e259fedb1f39
    resource: repo://yarn/private/install/node_modules.bzl
  - id: openwiki-source-6da6376cacb3a4c5f3725a78
    resource: repo://yarn/private/install/repository.bzl
  - id: openwiki-source-77af9b38275467de97821b41
    resource: repo://yarn/private/repositories.bzl
  - id: openwiki-source-d9081795909674dafc7044aa
    resource: repo://yarn/private/yarn_binary.bzl
  - id: openwiki-source-60f4d0e18953b7fc477fc496
    resource: repo://yarn/providers.bzl
generated: { by: "claude-code", at: "2026-11-19T18:41:03.606Z" }
verified:
  - by: openwiki/0.5.1
    at: 2026-11-19T18:41:03.606Z
---

# Public API surface

The ruleset exposes three symbols and two kinds of generated repository.
Everything else is an implementation detail, and that statement is enforced by
the build rather than by convention.

## The surface

The Bazel module is `parkrevil_rules_yarn`, a user-prefixed name the
registry asked for; the GitHub repository, its release archives and the
project's own prose keep `rules_yarn`. A consumer depends on the module and
loads its files under the module's name.

| Entry point | Symbol | What a consumer does with it |
| --- | --- | --- |
| `@parkrevil_rules_yarn//yarn:defs.bzl` | `yarn_binary` | declares a runnable Yarn target in a `BUILD.bazel` file |
| `@parkrevil_rules_yarn//yarn:extensions.bzl` | `yarn` | declares which Yarn version to fetch (`yarn.distribution`) and which projects to install (`yarn.install`), in `MODULE.bazel` |
| `@parkrevil_rules_yarn//yarn:providers.bzl` | `YarnNodeModulesInfo` | reads an installed tree from a rule of its own |
| a distribution repository | `@yarn` | the label passed to `yarn_binary`'s `yarn` attribute |
| an install repository | `@<name>//:node_modules` | the installed tree as artifacts, carrying `YarnNodeModulesInfo` |
| an install's pin repository | `@<name>_pin//:pin` | the command that writes the pin file, in a repository of its own that depends on no pinned file |
| an install repository | `@<name>//:node_modules/<package>`, `@<name>//:node_modules/@<scope>`, `@<name>//:<workspace>/node_modules/<package>` | one direct dependency's or scope's part of the tree — what it reaches through Yarn's links — carrying `YarnNodeModulesInfo` for that part |

A dependency's or scope's target is named after the link Yarn writes for it,
as `rules_js` names its `node_modules/<package>` targets. Its
`YarnNodeModulesInfo` keeps layout version 1: `files` holds the part, and
`root` is the `node_modules` directory the link is in, a workspace's for a
workspace's dependency, so a rule that takes `files` as inputs and resolves a
package from `root` works on every target.

`defs.bzl` and `extensions.bzl` are thin: each loads the private
implementation and rebinds it under a public name. That indirection is the seam — the implementation can
move or change shape inside `yarn/private/` without changing the label a
consumer loads.

`providers.bzl` is different: it defines the provider itself rather than
rebinding one. A provider's identity is the file that defines it, so a
provider defined in a private file could not be named by a consumer's rule at
all; defining it in the public directory is what makes the installed tree
usable from outside.

The public files carry the consumer-facing documentation. The extension file
documents the `MODULE.bazel` snippets for a distribution and an install; the
rule and both tag classes carry `doc` strings describing attributes,
repository naming, and the guarantees and non-guarantees of each.

## The boundary

Three mechanisms keep `yarn/private/` private, and they operate at different
layers:

- **Load visibility.** Every private `.bzl` file declares
  `visibility(["//tests/...", "//yarn/..."])`. Bazel enforces this by default;
  a package outside those patterns that tries to load one fails during loading
  with a `.bzl` load visibility violation, not at analysis or run time.
- **Target visibility.** Only the two `bzl_library` targets that back a public
  file — the extension and the rule — are exposed to `//yarn`. The repository
  and version libraries declare no visibility at all, so they stay private to
  `//yarn/private` and are reachable only from inside that package; the launcher
  template is exported privately as well. Each ruleset package also has an
  `all_files` filegroup, which the root's `local_repository_files` collects so
  the nested-Bazel tests' child workspace sees the ruleset's files; it is
  visible to this repository's own packages only (`//:__subpackages__`), so a
  consumer cannot depend on it.
- **Package layout.** The public directory contains no implementation, so there
  is nothing in it to depend on accidentally.

One private file has to be loaded from outside the ruleset: the rule an install
repository instantiates, `node_modules.bzl`, which declares
`visibility("private")`. A generated repository is not a package of the
ruleset, so no load-visibility list could admit it without admitting every
consumer. Instead each install repository holds a symlink to the file at its
own root and loads it from its own root package — a load from the same
package, which private visibility allows. A consumer's package loading it is
still refused.

## Dependency description

Each public file has a matching `bzl_library` target declaring its transitive
`.bzl` dependencies — `defs` depends on the private rule library, `extensions`
on the private extension library, which in turn depends on the repository and
version libraries and the two install repository rules; `providers` has no
dependencies. These targets are publicly visible and exist so downstream
tooling can describe the Starlark dependency graph.

Each also has a `starlark_doc_extract` target — `defs.doc_extract`,
`extensions.doc_extract`, `providers.doc_extract` — on that library, with
`render_main_repo_name` set so labels read `@parkrevil_rules_yarn//...`, the
module's name, as Bazel's documentation of the rule asks for files used from
other repositories.
Extraction loads every file the public file loads, so a library missing a
dependency fails the build. `tests/docs:docs_test` reads the extracted text
protos and requires a non-empty doc string on every rule, extension, tag
class, provider, attribute and field, and the public names to be present; an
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
fails analysis if the resolved toolchain carries only a host path. An install
unpacks its packages with actions on `@rules_nodejs//nodejs:toolchain_type`,
the exec toolchain, and refuses a host-path toolchain the same way; a package
built from its tarball is extracted with `tar.bzl`'s bsdtar toolchain, the
`@tar.bzl//tar/toolchain:type` toolchain type, for which `rules_yarn`
registers nothing of its own. The install
repository itself runs before toolchain resolution exists, so it takes Node.js
from the four per-platform repositories `rules_nodejs` creates for its default
toolchain, which `rules_yarn` names itself.

## Stability consequences

Because the entry point is a rule attribute taking a label — not a toolchain
type — a consumer's `BUILD.bazel` names the distribution explicitly. Changing
that shape would be a breaking change to every consumer, which is the main
reason the public surface is kept this small.
