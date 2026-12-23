## Context

`yarn.install` lays a project out with Yarn's `pnpm` linker and turns Yarn's `node_modules/.package-map.json` into artifacts (`layout.js`). A link whose target is not a store package is a link into the project, which `layout.js` records as a `workspaceLinks` entry and nobody creates. The repository rule stages only the root's and the workspaces' `package.json` files, so the project's own files are not in the install repository at all.

## Evidence

**What Yarn writes for `link:`.** Yarn 4.18.0 with `nodeLinker: pnpm`, on a project whose workspace `packages/backend` depends on `app` through `link:../app` (a workspace) and `plain` through `link:../../vendor/plain` (not one), wrote these entries in its package map:
- the backend's dependencies `"app": "../packages/app"` and `"plain": "../vendor/plain"`;
- keys `../packages/app` and `../vendor/plain` with no dependencies;
- the symlinks `packages/backend/node_modules/app -> ../../app` and `-> ../../../vendor/plain`.

The lockfile holds `app@link:../app::locator=backend%40workspace%3Apackages%2Fbackend` with `linkType: soft` and no checksum. `yarn install --immutable` succeeded offline with `vendor/` deleted, and wrote the same package map. A `link:` target is therefore recorded exactly as a workspace is: `layout.js` already derives it as a `workspaceLinks` entry, and only `check.js` refuses it. (Recorded run, 2026-12-09, macOS ARM64, Yarn 4.18.0 on Node.js 24.21.0.)

**Cross-repository symlinks do not survive runfiles.** On Bazel 9.2.0, a rule in the main repository declared a symlink artifact whose relative target was computed from the two artifacts' execution paths. The target was a directory artifact in a module extension's repository, and the link read `../external/+ext+other/pkg`. A sandboxed action read a file through the link. A test given both artifacts as runfiles did not: the link was copied verbatim, and in the runfiles tree the external repository is `<runfiles>/+ext+other`, a sibling of `_main`, not `_main/../external/+ext+other`. So every link the workspaces need, to store packages and to each other, has to be created inside one repository, and the store packages already live in the install repository.

**What Node.js resolves.** Node.js resolves a module from the real path of the file requiring it, unless `--preserve-symlinks` is given: by default it "will dereference the link and use the actual on-disk 'real path' of the module as both an identifier and as a root path to locate other dependency modules" (`doc/api/cli.md`, `--preserve-symlinks`, at v24.21.0). A source file reached through a symlink to the source tree would resolve its imports from the source tree, which has no `node_modules`. So the project's files have to be real files beside the `node_modules` the install creates. `rules_js` copies them to the output tree for the same reason (`js/private/js_library.bzl` at v3.5.1 loads `copy_to_bin` from `bazel_lib` and copies every input not listed in `no_copy_to_bin`).

**Scale.** On a 46-workspace Backstage project, the install records 161 links between workspaces, in 38 workspaces and the root. There are no cycles among them. Yarn allows cycles between workspaces, so the design must not rely on there being none.

## Goals / Non-Goals

**Goals:**
- With the project's sources given, each workspace's dependencies on other workspaces and each `link:` inside the project resolve from the installed tree, at run time as well as in actions, and offline.
- A target per workspace holding only what it reaches.
- Nothing changes for an install that is not given sources.

**Non-Goals:**
- Running project scripts or builds; that is the next change, which takes these targets as its input.
- `.bin` entries for a workspace's or a `link:` directory's own executables. Yarn's `pnpm` linker gives none for them either: the package map has no `bin` for a project directory.
- Installing a `link:` directory's own dependencies. Yarn does not install them either.

## Decisions

**Sources are given to the install as one label.** `sources` is an `attr.label` on the `install` tag. The extension passes it to the repository rule as a string in its canonical form (`@@//app:sources`), which the generated `BUILD` file can reference from the extension's repository (reviewer's run, Bazel 9.2.0). The install repository's canonical name is not stable, so a consumer cannot grant it `__pkg__` visibility. The target `sources` names therefore has to be `//visibility:public`, and the README and the attribute's doc say so; without it Bazel's visibility error names both targets. `yarn.install` takes `sources`, a label whose files are the project's own files: a `filegroup` in the consumer's repository, typically a `glob` of the project. Beyond that, the repository rule only writes the label into the generated `BUILD` file. It does not read the files, so editing a source reruns copy actions, not the install.
- Each file is copied to its path relative to the directory of `package_json`.
- Analysis fails, naming the file, if a file is outside that directory, in another repository, or under a `node_modules` directory.
- Two files that would land on the same path also fail, naming both. That can happen with a generated file whose path relative to the project matches a source's.
- Generated files are accepted like any other.
- Analysis also fails on a file under `.yarn/`, naming it: a zero-install cache or Yarn release has no place in a project's sources, and copying one would double the project's size.
- Analysis fails on a file at a name the install repository's root already holds (its staged inputs, its configuration files, `pin`'s output and the copy manifests' directory). `repository.bzl` reads those names from the directory it has just written, so the list cannot fall behind it.
- A source that is a directory is not a directory artifact (Bazel only warns that a label names a source directory), so it cannot be refused at analysis; the copy action refuses it, naming it.
- `:project` itself fails on any of these, so no target built from it gets a partial tree.
- Rejected: copying into the consumer's own package. Store packages are in the install repository, so links from there to them would cross repositories, which runfiles break (Evidence).

**`:node_modules` does not change.** Sources, copies, project links and the workspace targets are a separate rule, `yarn_project`, which the generated `BUILD` file declares as `:project` with `manual`. It takes `:node_modules`, and its `_YarnNodeModulesPartsInfo` for the parts, as an attribute. So a bad source or a missing directory fails only targets built from `:project`. `:node_modules` and the targets per direct dependency keep their files, runfiles and provider exactly as before, with no dangling project links.

**Files are copied with the Node.js toolchain, one action per workspace.** A file belongs to the deepest workspace whose directory contains it, or to the root. A `link:` directory that is not a workspace counts as part of the workspace that contains it, or of the root. Each workspace's files are copied by one action that declares each file as an output.
- Per-file outputs are needed because a workspace's `node_modules` symlinks must sit beside its files, and Bazel does not allow an output inside a directory artifact.
- One action per workspace keeps an edit to one workspace from copying another, without one process per file.
- The copier is a script run by the registered Node.js toolchain, so it needs no host tool (AGENTS.md, "Always").

**Project links are symlink artifacts inside the install repository.** For each recorded link into the project, `yarn_node_modules` declares a symlink artifact at its path, with the relative target Yarn wrote. `layout.js` keeps the record and renames it `projectLinks`, since it now holds `link:` targets as well as workspaces. A link whose target directory has no copied file fails analysis, naming the link and its directory: Yarn would have made a link to an empty directory, which nothing can import.

**Each workspace is a target.** The generated `BUILD` file declares one target per workspace, `:<workspace>/workspace`, and `:workspace` for the root, each tagged `manual`. Without the tag, an install with no `sources` would fail `bazel build @npm//...`: a reviewer's run printed "Analysis of target '@@+ext+inst//:workspace' failed; build aborted", and the `manual` tag removed it from the wildcard. `yarn_project` computes each one's part in Starlark at analysis, from attributes the repository rule writes. A part holds:
- the workspace's copied files, links and `.bin` entries;
- the part of the root and of every workspace whose directory encloses its own. Node.js walks up from a workspace's file through their `node_modules`, and workspace configuration commonly reads root files such as a base `tsconfig.json`;
- the parts of the direct dependencies it reaches through store links;
- for each project link, the part of the workspace holding the target directory: the directory itself when it is a workspace, otherwise the deepest workspace containing it, or the root. Node.js resolves a linked file's requires from its real path, walking up through that workspace's `node_modules`, so the directory's files alone would not do; and they are outputs of that workspace's one copy action, so building them copies that workspace anyway (review finding, 2026-12-09).

Each part is computed once, with a visited set, so a cycle between workspaces ends where it closes. `layout.js` cannot compute it because it does not see sources.

Names: a workspace's directory is already a label path (`workspaces` lists its `package.json`). A workspace target's name is its directory followed by `/workspace`, and a direct dependency's target is `<owner>/node_modules/<name>`. They could coincide only for a workspace whose directory is under a `node_modules` directory, and a source there is refused.

**The provider keeps version 1.** A workspace's target carries `YarnNodeModulesInfo`:
- `files` is everything the part holds, now including copied source files.
- `root` is the workspace's own `node_modules`.
- The other fields are as for `:node_modules`.

A consumer that takes `files` as inputs and resolves from `root` works unchanged. The workspace's own directory is `root`'s parent. `workspace_links` keeps its name and now holds every link into the project, to a workspace or a `link:` directory, as `projectLinks` does. Its doc no longer says the links are not created: `:project` creates them. `:node_modules` itself still holds none.

**Without `sources` nothing changes.** Project links are not created, and the targets per direct dependency are unchanged. A workspace's target still exists, but building it fails at analysis, naming the `sources` attribute it needs. That is an error rather than a tree missing a dependency, and it does not break installs that never use workspace targets.

**`link:` is checked before installing.** `check.js` accepts a `link:` entry whose path, joined to the directory of the workspace named by its `locator` parameter, stays inside the project, and is neither the declaring workspace's own directory nor one of its ancestors. A link to an ancestor would put a directory inside itself. It refuses, naming the entry and the reason:
- a `link:` that leaves the project;
- a `link:` to the declaring workspace or an ancestor of it;
- a `link:` whose `locator` is missing or is not a workspace. `portal:`, `file:`, `exec:` and `git:` stay refused.

## Risks / Trade-offs

- **Runfiles are links to the execution root's outputs.** Node.js resolves from the real path of a file, which is in `bazel-out`, so outside a sandbox or remote execution it can find files an earlier build left there that the target does not hold. The same is true of store packages today. The tests therefore check what each target's runfiles hold, not only that `require` succeeds, and the integration tests run in a fresh output base.

- **Paths change.** The copied files live in the install repository's output tree (`bazel-bin/external/<repository>/...`), not under the consumer's package. Stack traces and coverage name those paths, and a tool that maps coverage to sources has to strip that prefix. It is the price of keeping every link inside one repository (Evidence).
- **Bazel packages inside the project.** A file in a Bazel package below the project root can be in `sources` (a label is a label), and it is copied to its project path, not its package's.
- **Every source is an input of the install's targets.** That is analysis of the `sources` target, not fetching. Changing sources never refetches.
- **Limit: a failed install declares only `:node_modules` and `:pin`,** as before. A workspace's target is then Bazel's "no such target", and building `:node_modules` reports why.
- **Limit: a `link:` directory's own dependencies are not installed,** as in Yarn. Code there that imports packages finds what Node.js finds from its real path: the copied directory's ancestors' `node_modules`, which for a directory outside any workspace is the root's, held by every workspace's part.
