## Context

An install lays out every dependency with Yarn's pnpm linker, one directory artifact per store package and one symlink artifact per link (`node_modules.bzl`). The production closure (`openspec/changes/production-closure/`) added a second layout: Yarn's own `yarn workspaces focus <workspace> --production` with the `node-modules` linker, run in the install repository on a fresh copy of the staged project, each location matched to the install's store artifact by devirtualized locator and compared byte for byte (`production.js`), given as per-package artifacts and data.

The consumer of this change is Oja's Backstage bundle actions and its Jest test actions, which run on Linux x86-64 remote executors and today take a `node_modules.tar` the host builds with a plain `yarn install` and the `node-modules` linker. Neither existing layout fits them. `@npm//:node_modules` is strict, and Backstage loads packages its manifests do not declare; it keeps one copy per peer set, which webpack would bundle twice. A production target is one workspace's production dependencies, without dev dependencies, as hundreds of artifacts; the actions want the whole project's tree, dev dependencies included, as one input, so that the remote executor's Merkle-tree digest of it is computed once and reused across actions.

## Evidence

Runs on macOS arm64 (Darwin 27.2), Node.js 24.21.0 (the rules_nodejs toolchain's), Yarn 4.18.0 (the pinned bundle), 2026-12-13.

- A workspace's `bin` is linked only when its file exists, in a full install as in a focus. A project with workspaces `app` (declaring `bin: {appcli: "cli.js"}`) and `backend` (depending on `app` through `link:`), manifests only, `nodeLinker: node-modules`, `yarn install` against the fixture registry: no `node_modules/.bin/appcli`, and `.yarn-state.yml` records no bin for `app`. With `packages/app/cli.js` present (644): `node_modules/.bin/appcli -> ../app/cli.js` (through the workspace link `node_modules/app`), `packages/app/node_modules/.bin/appcli -> ../../cli.js`, and `cli.js` made 755. The install repository runs Yarn on the staged manifests, so the tree would lack the link a checkout's own install has whenever the bin's file is in the checkout.
- The same run's layout of the Backstage shape: `node_modules/app -> ../packages/app` and `node_modules/backend -> ../packages/backend` (the root's links to its workspaces, recorded in `.yarn-state.yml` as the workspaces' locations), `packages/backend/node_modules/app -> ../../app` (the `link:` dependency, its own locator `app@link:../app::locator=backend%40workspace%3Apackages%2Fbackend`), and every package location under the root's `node_modules`, a conflicting version nested (`node_modules/pb-two/node_modules/right`).
- Bazel does not keep the modes a tree artifact's action writes: an earlier revision of the assembler wrote 0644 and 0755, and every file of the tree in the output base is 0555 after the action (`hoisted_test.sh`, "Yarn's tree", which prints the modes it finds). The production design found the same for the install's store directories (its Evidence: 580 of 580 files 555).
- `hoisted_test.sh` (tasks.md 2.2), macOS arm64, a project with the Backstage shape, a hoisting conflict, a package with two peer sets and dev dependencies with a bin: the tree plus the links given as data is exactly the pinned Yarn's own `yarn install` with the `node-modules` linker, files by bytes and links by target, and the executables are its execute bits; two fetches in output bases with the repository contents cache off give a byte-identical listing. (An earlier revision ran this under umask 027 as a check of the pinned modes; it could not fail, since 027 masks no owner bit, and the claim is dropped. The assembler's explicit modes are proven by `hoisted_test.js` instead, with inputs at 0644, 0600 and 0555.)

## Goals / Non-Goals

Goals: give a consumer, on request, the whole project's tree as Yarn's `node-modules` linker lays it out, dev dependencies included, for one named platform, as one directory artifact of the install's own package files, whose Bazel digest is the same across clean fetches and execution platforms; nothing runs but Yarn's layout and copying.

Non-goals: the project's own files (the consumer stages its workspaces, as it does today); a tree per workspace or without dev dependencies (that is `production`); a tree for several platforms, or for the host's; running anything in the tree inside Bazel (`yarn_run` over it, runfiles); Yarn's `node-modules` linker settings.

## Decisions

### Yarn lays the tree out, with a full install

The tree is the output of the pinned Yarn's `yarn install --immutable --mode=skip-build`, run by the install driver after the install and the production focuses, in a fresh copy of the staged project (manifests, lockfile, patches, carried settings; no `node_modules`, no install state), with `YARN_NODE_LINKER=node-modules`, `YARN_ENABLE_SCRIPTS=false`, the install's settings, Yarn cache and loopback registry. It is a full install, not a focus: a plain `yarn install` with the `node-modules` linker is what the consumer runs today, and focusing every workspace would be a second definition of the same tree. Any request the loopback registry refused fails the fetch, whatever Yarn's exit status, naming each: the install's own `--immutable` run on the same manifests a moment before already held the project to its lockfile, so a refused request is this run resolving what the install did not.

The run happens only when `hoisted` is true: an install without it runs no other Yarn, reads no workspace manifest it did not before, writes no other file and generates no other target.

### The derivation is production's, generalised

`deriveTree` in `production.js` is the production derivation with one more parameter, `kind`, `production` or `hoisted`, which has no default: a caller that forgets it gets an error, not one of the two behaviours. `deriveProduction` and `deriveHoisted` name the two calls; `deriveHoisted` refuses a `focus`. Both read `.yarn-state.yml` and `.package-map.json` and require them to agree, map each package location to the install's store directory by devirtualized locator, compare files byte for byte with the same execute bits except `.bin` targets', refuse a package that ships files in its own root `node_modules` with the message saying the linker empties it, and refuse a link that leaves the project or leads to nothing accounted for. A location Yarn's records give that is not on disk is an error (the production derivation threw on it; it now names it). A file in a `node_modules`, scope or `.bin` directory is an error, but Yarn's two records in the root's `node_modules`: the derivation walks only locations, scopes, `.bin` and links, so any other file would drop out of the tree without a word.

What differs for `hoisted`:

- Dev dependencies are in the tree because the run is a full install; the derivation does nothing for them.
- A link is part of the tree when what it leads to is inside a package location itself, the deepest location containing it being a directory, not one of Yarn's links: `.bin` entries and links into nested locations. Any other link must lead to or into a workspace or `link:` directory, possibly through one of Yarn's link locations (as a `link:` dependency's `.bin` entry would, `node_modules/.bin/x -> ../v/cli.js` with `node_modules/v -> ../vendor/v`), and is given as data with the directory it leads into. The tree holds no workspace, so a link to one would dangle in it.
- A package named in `build` is allowed. Yarn's tree is compared with the install's unbuilt store directory, both laid out with `--mode=skip-build`; the tree takes the store target, whose artifact is the install's build output for that directory. It is refused only when the install has more than one store directory for its devirtualized locator: each is built against the peers its own links give it, so no one build is the tree's.
- A workspace that declares `bin` is refused before any Yarn run (below), not in the derivation.

### Workspace bins are refused

The brief left workspace bins open, to be refused only if a real problem appeared. One did (Evidence): Yarn links a workspace's bin only when its file exists, and the install repository runs Yarn on the staged manifests, where it never does. The tree would silently lack the `.bin` entry a checkout's own install has, and the entry it would have depends on the checkout's files (a bin under `dist/` is linked only after a build). Creating placeholder files to make Yarn link them would invent a step Yarn's run does not have, and would make Yarn chmod a file the consumer owns. So `hoistedRefusals` refuses any workspace manifest, the root's included, that declares `bin`, naming it. Backstage's workspaces in the production closure declare none (production design, Evidence); whether any of the consumer's 46 declares one is for the consumer to see when it sets `hoisted`.

### One named platform

`hoisted` requires `supported_architectures` to name exactly one `os`, one `cpu` and one `libc`, none of them `current`, refused before any Yarn run naming the key. `production` requires each key named and allows `current` or several values; the tree is stricter because it is one input for one executor platform, and the consumer's first check is that a macOS host fetching for Linux and a Linux host give the same tree, which `current` (the host's) or several platforms' packages would break. The platform and linker-setting checks are factored out of `productionRefusals` into `architectureRefusals` (with `single` saying which rule applies; it too has no default) and `linkerRefusals`, which both attributes call; `productionRefusals`' messages are unchanged but for "the production closure is for" where they said "the production tree is for".

### One tree artifact, assembled by copying

`yarn_hoisted` declares one directory, `_rules_yarn/hoisted/tree` (under `_rules_yarn/`, which no copied source may take), and one action, `hoisted.js` run with the Node.js toolchain, writes it from the store targets of the tree's locations and a configuration file. The directory stands for the project root: `node_modules/…` and any `<workspace>/node_modules/…` Yarn writes, so the consumer copies it over its staged project.

Each package's directory is copied, never linked or hardlinked, so the tree holds bytes and no path of the action's inputs; a sandbox stages input files as links, so inputs are read through links, and a package holds none of its own (the install refuses one that does). Locations are placed in byte order of path, so a parent is copied before a location nested in it, and two packages never write one path (`COPYFILE_EXCL`). Every file is 0755 and every directory 0755, whatever the input's mode (below), with the umask pinned to 022; the links the tree holds are created last with Yarn's relative targets, each checked to stay in the tree. Every executable Yarn's tree has must be a file the assembler copied. Nothing depends on the host's clock, user or order of directory entries.

The target's own name, `hoisted`, joins the names a source among `sources` may not take at the project root, as `production` and `store` are, and only when `hoisted` is set, so an install without it refuses no source it accepted before. (Not covered by a test in this change: the integration test gives no `sources`.)

Yarn's records, `node_modules/.yarn-state.yml` and `node_modules/.package-map.json`, are not in the tree: they are not package files, no package-file comparison vouches for their bytes, and the consumer's actions run Node.js, not Yarn, in the tree.

### One mode for every file; Yarn's modes are data

Bazel digests a tree artifact by its files' contents and execute bits and its links' targets. It uploads every output file it produces locally as executable (the independent review's finding; what this change saw is the tree's files at 0555 in the output base, Evidence), while a remote executor reports the modes it finds in its own output. A tree with Yarn's modes, 0644 and 0755, would therefore have one digest when assembled locally and another when assembled remotely, and every action that takes it, a bundle or a Jest run, would miss the cache whenever the two met. So the assembler writes every file 0755, whatever the input's mode (Bazel's 0555 locally, the remote input's own elsewhere), and every directory 0755: the execute bit is the same wherever the action runs, so the digest depends on contents and links alone. Yarn's modes are kept as data: `YarnHoistedInfo.executables` lists the files Yarn's tree has executable, as `YarnProductionInfo` does per location, for a consumer that applies them itself. It covers Yarn's tree only: files a native build adds to a package named in `build` are in no Yarn run, so they are not in it. With every file executable, `.bin` entries run (the integration test runs one from a copy of the tree).

### `YarnHoistedInfo`

- `tree`: the directory `File`, not a depset, so that a consumer passes the one input and its digest is reused across actions; `DefaultInfo.files` is `depset([tree])`.
- `links`: each link into a workspace or `link:` directory, by path under the project root, to Yarn's relative target. `directories`: the directories they lead into. The consumer creates the links where it stages the workspaces, as `YarnProductionInfo`'s consumer does.
- `built`: the locations holding built packages, which are in `tree`; listed so a consumer can assert them.
- `executables`: as above, Yarn's tree only.
- `listing`: below.
- `architectures`, `yarn_version`, `node_version`: as `YarnProductionInfo` has them.

### Reproducible across fetches and hosts

The tree is a function of Yarn's layout, which the install's lockfile, architectures and pinned Yarn decide, and of the install's package artifacts, already reproducible (`openspec/changes/reproducible-install/`). Bazel digests a tree artifact by its files' contents and execute bits and its links' targets, not by mtimes or owners, and the execute bit is the same for every file. The integration test builds the tree in a second output base with the repository contents cache off (`--repo_contents_cache=`), so the install, Yarn's hoisted run and the assembly all run again, and requires the listing byte-identical, the same paths, and the second tree again equal to Yarn's own run.

A macOS host fetching for Linux and a Linux host cannot be compared in one test. Whether they give the same tree is not yet known: the comparison has not run. To make it checkable, the assembly writes the tree's listing from a walk of the assembled tree on disk, not from the configuration it was given: one line per entry in byte order of path, `d <path>`, `f <x or -> <sha256> <path>` with the owner execute bit as found, `l <path> -> <target>`, given as `YarnHoistedInfo.listing` and the `listing` output group. The integration test walks the tree in the output base itself and requires the listing equal to that walk, every file executable. To compare hosts, run on each, in the consumer's project:

```fish
bazel build @npm//:hoisted --output_groups=listing
shasum -a 256 bazel-bin/external/*/_rules_yarn/hoisted/listing.txt
```

and compare the digests (the integration test prints its own fixture's). Equal listings mean equal paths, file bytes, execute bits and link targets, which is what Bazel digests; a difference names its path in a `diff` of the two files.

### Cheap when nothing changed

The repository stays reproducible, so the repository contents cache keeps it, with the hoisted layout in its generated `BUILD` file; `hoisted.json` is read and deleted, so nothing of the run but the target is kept. The hoisted Yarn run happens only when `hoisted` is true, on the install's warm Yarn cache. The assembly is one action keyed on its inputs: the store artifacts it copies, the configuration and `hoisted.js`.

### Built packages need a Linux target platform

With a package in `build`, the install's `:node_modules` is `yarn_node_modules_built`, which fails analysis naming the packages when the target platform is not Linux, and the tree's store target for a built package is that rule's build output. So `:hoisted` fails with the same message on such a platform, as the consumer accepts, and never takes host-built files. With nothing built, the assembly is plain copying and runs on any execution platform.

## Risks / Trade-offs

Risks:

- `.yarn-state.yml`, `.package-map.json` and the install state are Yarn's internal records; the production derivation's format and agreement checks apply unchanged, and the integration test's ground truth catches a change they do not see.
- Every file of the tree is executable; a consumer that relies on a file not being executable must apply `executables` itself.
- A store artifact chosen for a package with several unbuilt instances is any one of them; production's evidence (463 of 463 instance directories identical) and the per-location comparison stand for it.

Known limits:

- The tree is for one named platform, and `libc` must be named, so a tree for macOS cannot be given.
- A project that sets any `node-modules` linker setting, or a workspace that declares `bin`, cannot have a hoisted tree.
- A package named in `build` with several instances in the install cannot be in it; a built package needs a Linux target platform.
- Yarn's records are not in the tree.
- Changing `hoisted` runs the whole install again, without downloading.

## Deviations found while implementing

- The assembler first read its inputs without following links and refused the first file of the first package: darwin-sandbox stages each file of an input tree artifact as a link to it. It reads through links now; a package's own links are refused by the install before any target exists (`driver.js`).
- Bazel leaves the tree's files 0555 whatever the assembler writes (Evidence), so `executables` was added to the provider, which the brief did not list.
- An independent review found that the assembler's first modes, Yarn's 0644 and 0755, would give a locally assembled tree another digest than a remotely assembled one; every file is 0755 now ("One mode for every file"). It also found the integration test's expectation of the listing taking its modes from `executables`, the assembler's own input, so the listing witnessed nothing about modes; the listing records each file's execute bit as found on disk, and the test's expectation is its own walk of the tree with every file required executable. And it found `linksUnder` passing over any file in a `node_modules`, scope or `.bin` directory, so a stray file dropped out of both trees without a word; every such file but Yarn's two records in the root's `node_modules` is refused now, which `production` gets too.

## Open Questions

- Whether any of the consumer's workspaces declares `bin`. If one does, the choice is between refusing (this design) and making Yarn link it in the copy, which needs the bin's file there.
