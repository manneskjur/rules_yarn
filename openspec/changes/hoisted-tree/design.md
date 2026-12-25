## Context

An install lays out every dependency with Yarn's pnpm linker, one directory artifact per store package and one symlink artifact per link (`node_modules.bzl`). The production closure (`openspec/changes/production-closure/`) added a second layout: Yarn's own `yarn workspaces focus <workspace> --production` with the `node-modules` linker, run in the install repository on a fresh copy of the staged project, each location matched to the install's store artifact by devirtualized locator and compared byte for byte (`production.js`), given as per-package artifacts and data.

This change is for a consumer whose bundle and Jest test actions run on Linux x86-64 remote executors and today take a `node_modules.tar` the host builds with a plain `yarn install` and the `node-modules` linker. Neither existing layout fits them. `@npm//:node_modules` is strict, and Backstage, which the project is built on, loads packages its manifests do not declare; it keeps one copy per peer set, which webpack would bundle twice. A production target is one workspace's production dependencies, without dev dependencies. The actions want the whole project's hoisted layout, dev dependencies included.

## Evidence

Runs on macOS arm64 (Darwin 27.2), Node.js 24.21.0 (the rules_nodejs toolchain's), Yarn 4.18.0 (the pinned bundle), 2026-12-13 and 2026-12-15.

- A workspace's `bin` is linked only when its file exists, in a full install as in a focus. A project with workspaces `app` (declaring `bin: {appcli: "cli.js"}`) and `backend` (depending on `app` through `link:`), manifests only, `nodeLinker: node-modules`, `yarn install` against the fixture registry: no `node_modules/.bin/appcli`, and `.yarn-state.yml` records no bin for `app`. With `packages/app/cli.js` present (644): `node_modules/.bin/appcli -> ../app/cli.js` (through the workspace link `node_modules/app`), `packages/app/node_modules/.bin/appcli -> ../../cli.js`, and `cli.js` made 755. The install repository runs Yarn on the staged manifests, so the layout would lack the link a checkout's own install has whenever the bin's file is in the checkout.
- The same run's layout of a root that links its workspaces, one of them through `link:`: `node_modules/app -> ../packages/app` and `node_modules/backend -> ../packages/backend` (the root's links to its workspaces, recorded in `.yarn-state.yml` as the workspaces' locations), `packages/backend/node_modules/app -> ../../app` (the `link:` dependency, its own locator `app@link:../app::locator=backend%40workspace%3Apackages%2Fbackend`), and every package location under the root's `node_modules`, a conflicting version nested (`node_modules/pb-two/node_modules/right`).
- The first revision of this change gave the layout as one directory artifact, written by one action that copied every package into it. The consumer ran it on its remote executors (a 46-workspace project, about 195,000 files): the install's per-package extraction worked, about 2,600 actions, and the one assembly action failed on the executor's quota of 65,536 output files per action. (Reported by the consumer; not reproduced here.)
- Bazel does not keep the modes an action writes into a directory artifact locally: every file of the install's package artifacts in the output base is 0555 (the production design's Evidence: 580 of 580; `hoisted_test.sh` prints the modes it finds).
- `hoisted_test.sh` (tasks.md 2.2): see tasks.md 4.2 for the runs.

## Goals / Non-Goals

Goals: give a consumer, on request, the whole project's layout as Yarn's `node-modules` linker writes it, dev dependencies included, for one named platform, as data over the install's own package artifacts, which a remote executor can take whatever the project's size and which a lockfile change touches only where packages changed; and a listing by which two hosts' layouts can be compared. Nothing runs but Yarn's layout at fetch.

Non-goals: the project's own files (the consumer stages its workspaces, as it does today); a layout per workspace or without dev dependencies (that is `production`); a layout for several platforms, or for the host's; built packages; running anything in the layout inside Bazel (`yarn_run` over it, runfiles); Yarn's `node-modules` linker settings.

## Decisions

### Yarn lays the project out, with a full install

The layout is the output of the pinned Yarn's `yarn install --immutable --mode=skip-build`, run by the install driver after the install and the production focuses, in a fresh copy of the staged project (manifests, lockfile, patches, carried settings; no `node_modules`, no install state), with `YARN_NODE_LINKER=node-modules`, `YARN_ENABLE_SCRIPTS=false`, the install's settings, Yarn cache and loopback registry. It is a full install, not a focus: a plain `yarn install` with the `node-modules` linker is what the consumer runs today, and focusing every workspace would be a second definition of the same layout. Any request the loopback registry refused fails the fetch, whatever Yarn's exit status, naming each: the install's own `--immutable` run on the same manifests a moment before already held the project to its lockfile, so a refused request is this run resolving what the install did not.

The run happens only when `hoisted` is true: an install without it runs no other Yarn, reads no workspace manifest it did not before, writes no other file and generates no other target.

### Data over the store artifacts, not one tree

The first revision copied every package into one directory artifact in one action. That is the wrong shape for remote execution (Evidence): an executor limits the files one action may write, and a project of that size exceeds it; and any lockfile change re-ran the one action and re-copied every package, so every action that took the tree got a new input digest of the whole project. The install already has one directory artifact per package, extracted by one action each, whose cache entries a lockfile change leaves alone but for the packages it changes. So the layout is now data over those artifacts: each install path to its package's artifact, the `.bin` entries and the links into the project with Yarn's targets. No action reads or writes the packages for it; `hoisted.js` and its action are gone.

The artifact of a location is the store target `production` uses, `:store/<name>@<version>-<hash>`, named by the devirtualized locator's hash, so that it does not move when unrelated dependencies change the install's virtual instances. Several locations of one package share it (a package with two peer sets is one artifact at two locations); the derivation compares every location with it byte for byte.

### `YarnHoistedInfo`

- `packages`: a dict from each location, by path under the project root, to the package's directory `File`. A Starlark dict from string to `File` serves both a rule that declares symlinks with `ctx.actions.symlink` and one that writes a staging manifest.
- `bins`: the `.bin` entries that lead into package locations, by path, to Yarn's relative target. They are the only links Yarn's node-modules linker writes among package locations; any other link that leads into one is refused at fetch, rather than given where a consumer would take it for a bin.
- `links` and `directories`: each link into a workspace or `link:` directory (including a `.bin` entry that leads into one through a `link:` location) to Yarn's relative target, and the directories they lead into, which the consumer places.
- `files`: a depset of the package artifacts, each once, for action inputs; `DefaultInfo.files` is the same depset.
- `executables` and `made_executable`: below.
- `listing`: below.
- `architectures`, `yarn_version`, `node_version`: as `YarnProductionInfo` has them.

### Modes: Yarn's are data, and so is what Yarn changed

A package artifact's modes are its extraction's: `extract.js` keeps the tarball's file modes. Bazel reports every file of an artifact it produced locally as 0555 (Evidence); a remote executor reports the modes it found. Yarn's tree differs from the install's extraction in one way only, which the derivation allows and nothing else: Yarn makes each `.bin` target executable. Under the copied tree the assembler made every file 0755, so a `.bin` entry ran wherever it was assembled; staged as links to the artifacts, a `.bin` target is executable only where the artifact's file is. So `executables` keeps Yarn's execute bits by install path, for a consumer that applies Yarn's modes itself, and `made_executable` names the files of it the install's directory does not have executable, which are the ones a consumer must run through `node` or make executable in its own copy where an artifact keeps the tarball's modes. Every other file has the same owner execute bit in Yarn's tree and the install's directory (the derivation checks it).

### Staging, and resolution through links

A consumer stages the layout where its action runs: each location as a symbolic link to its artifact, in byte order of path; a location that others lie inside (`node_modules/a` holding `node_modules/a/node_modules/b`) as a directory holding one link per entry of its artifact, so the nested ones can be placed in it. The artifact holds nothing in its own root `node_modules`: a package that ships files there is refused, since the linker empties that directory. Then each of `bins` and `links` as a symbolic link with Yarn's target, and every workspace and `link:` directory it uses from its own sources: `directories` lists only those some link leads into, so a workspace no link leads into (the root, or one nothing depends on) is the consumer's to stage all the same.

Node.js resolves a module's dependencies from its real path unless told otherwise, and an artifact's real path is the install's store, where a package's hoisted dependencies are not. So the consumer runs Node.js with `--preserve-symlinks --preserve-symlinks-main`, which resolves from the path through the staged links. Under `--preserve-symlinks-main` the main module keeps the path it was given, so a `.bin` entry whose program requires a file beside itself (the fixture's `peerbin`, `require('./index.js')`) must be run by its target, the entry's path joined with its relative target, not by the entry's own path; the integration test runs every `.bin` entry that way and compares the output with Yarn's own tree under plain Node.js.

### Built packages are refused

The copied tree took a package named in `build` as the install's build of its one store directory, refused when the install had several instances of it. The consumer builds nothing, and with data over the store artifacts a built package would need its own mapping to the build's outputs. So `hoisted` together with a non-empty `build` is refused by `hoistedRefusals`, before any Yarn run, naming the packages; the derivation refuses a built package for both kinds as a second hold, with `production`'s message unchanged. The instance bookkeeping the copied tree needed for built packages is removed, since nothing reads it.

### The derivation is production's, generalised

`deriveTree` in `production.js` is the production derivation with one more parameter, `kind`, `production` or `hoisted`, which has no default: a caller that forgets it gets an error, not one of the two behaviours. `deriveProduction` and `deriveHoisted` name the two calls; `deriveHoisted` refuses a `focus`. Both read `.yarn-state.yml` and `.package-map.json` and require them to agree, map each package location to the install's store directory by devirtualized locator, compare files byte for byte with the same execute bits except `.bin` targets', refuse a package that ships files in its own root `node_modules` with the message saying the linker empties it, refuse a package named in `build`, and refuse a link that leaves the project or leads to nothing accounted for. A location Yarn's records give that is not on disk is an error. A file in a `node_modules`, scope or `.bin` directory is an error, but Yarn's two records in the root's `node_modules`: the derivation walks only locations, scopes, `.bin` and links, so any other file would drop out of the layout without a word.

What differs for `hoisted`:

- Dev dependencies are in the layout because the run is a full install; the derivation does nothing for them.
- A `.bin` entry that leads into a package location itself, the deepest location containing its target being a directory and not one of Yarn's links, is one of `bins`. Any other link into a package location is refused. Any other link must lead to or into a workspace or `link:` directory, possibly through one of Yarn's link locations (as a `link:` dependency's `.bin` entry would, `node_modules/.bin/x -> ../v/cli.js` with `node_modules/v -> ../vendor/v`), and is one of `links`, with the directory it leads into.
- Each location gives `madeExecutable`, and each store target a content digest, for the listing.
- A workspace that declares `bin` is refused before any Yarn run (below), not in the derivation.

### Workspace bins are refused

Yarn links a workspace's bin only when its file exists (Evidence), and the install repository runs Yarn on the staged manifests, where it never does. The layout would silently lack the `.bin` entry a checkout's own install has, and the entry it would have depends on the checkout's files (a bin under `dist/` is linked only after a build). Creating placeholder files to make Yarn link them would invent a step Yarn's run does not have, and would make Yarn chmod a file the consumer owns. So `hoistedRefusals` refuses any workspace manifest, the root's included, that declares `bin`, naming it.

### One named platform

`hoisted` requires `supported_architectures` to name exactly one `os`, one `cpu` and one `libc`, none of them `current`, refused before any Yarn run naming the key. `production` requires each key named and allows `current` or several values; the layout is stricter because it is for one executor platform, and the consumer's first check is that a macOS host fetching for Linux and a Linux host give the same layout, which `current` (the host's) or several platforms' packages would break. The platform and linker-setting checks are `architectureRefusals` (with `single` saying which rule applies; it has no default) and `linkerRefusals`, which both attributes call.

### The listing, and what makes two hosts comparable

The repository rule writes the listing, `_rules_yarn/hoisted/listing.txt` in the install repository (under `_rules_yarn/`, which no copied source may take), from the driver's derivation; `yarn_hoisted` gives that file as `listing` and the `listing` output group. No action computes it, since a digest action over every package would be one more action over the whole project; the driver already holds each store directory it compared, so a digest of it costs a walk it has made.

Each line is the JSON text of an array of strings, as JavaScript's `JSON.stringify` writes it (no whitespace; `"`, `\` and every character below U+0020 escaped, as `\"`, `\\`, `\b`, `\t`, `\n`, `\f`, `\r` or `\u00xx` in lower-case hex; every other character as itself), then a newline, the file UTF-8. Paths and link targets are names the packages and Yarn chose, and a name may hold a newline or ` -> `; unescaped, `a -> b` linking to `c` and `a` linking to `b -> c` would give one line, so every field is escaped. Kinds in this order, and within a kind in the order of the UTF-8 bytes of the path: `["p", <path>, <store target>, <digest>]`, `["b", <path>, <target>]`, `["l", <path>, <target>]`, `["d", <path>]`, `["x", <path>]`, `["m", <path>]`.

A location's digest is the lower-case hex SHA-256 of the UTF-8 bytes of one line per entry of the store directory, by the same encoding, in the order of a depth-first walk: each directory's names sorted by their UTF-8 bytes, and a directory's line followed at once by the lines of what it holds. An entry's line is `["d", <path>]`, `["f", <hex SHA-256 of its bytes>, <path>]` or `["l", <path>, <target>]` (a link is not followed), the path relative to the directory, its names joined by `/`. The order is the walk's, not a sort of whole paths: a sort of paths with directories keyed `<path>/`, which the first revision used, parts from the walk where a directory sits beside a file sharing its prefix and a character below `/` (lodash's `fp/` beside `fp.js`), and JavaScript's string order parts from UTF-8's between a character outside the Basic Multilingual Plane and one from U+E000 to U+FFFF; an independent review found the first revision's witnesses agreeing with its code only because no fixture held such names. Both orders are now exercised (`shape-prefix` in the fixture registry, and the unit fixtures), and a reimplementation from this text is what the tests compare against. Modes are not in the digest, since an artifact's modes depend on where it was produced (above) and the digest is to describe the artifact wherever it was built; the `x` and `m` lines give the execute bits instead, Yarn's and the install directory's both, since every file not in `m` has the same bit in both. The store target is named by the devirtualized locator's hash. So nothing of the host is in the listing, and two hosts' listings are equal exactly when the two fetches gave the same locations, the same package contents at each, the same bins, links, directories and execute bits.

The listing describes the store directories the driver compared with Yarn's tree at fetch, not the artifacts actions extract from the same archives. Equal listings on two hosts therefore do not by themselves show that artifacts extracted on a remote executor hold the same bytes; that rests on the install's reproducible extraction (`openspec/changes/reproducible-install/`), and the integration test checks the artifacts against the listing on one host only.

The integration test holds each line to independent witnesses: each digest equal to a digest the test computes from the artifact in the output base and from Yarn's own location in its separate run, the bins and links to Yarn's links, the `x` and `m` lines to Yarn's execute bits. To compare hosts, run on each, in the consumer's project, `bazel build @npm//:hoisted --output_groups=listing` and compare the listing files' SHA-256; a difference names its path in a `diff` of the two files.

### Reproducible across fetches and hosts

The layout is a function of Yarn's layout, which the install's lockfile, architectures and pinned Yarn decide, and of the install's package artifacts, already reproducible (`openspec/changes/reproducible-install/`). The integration test fetches again in a second output base with the repository contents cache off (`--repo_contents_cache=`), so the install and Yarn's hoisted run happen again, and requires the listing byte-identical, the same locations, and the second layout, staged, again equal to Yarn's own run. A macOS host fetching for Linux and a Linux host cannot be compared in one test; the listing is how the consumer compares them.

### Cheap when nothing changed

The repository stays reproducible, so the repository contents cache keeps it, with the hoisted layout in its generated `BUILD` file and the listing beside it; `hoisted.json` is read and deleted. The hoisted Yarn run happens only when `hoisted` is true, on the install's warm Yarn cache. `yarn_hoisted` runs no action.

## Risks / Trade-offs

Risks:

- `.yarn-state.yml`, `.package-map.json` and the install state are Yarn's internal records; the production derivation's format and agreement checks apply unchanged, and the integration test's ground truth catches a change they do not see.
- A consumer that runs Node.js without `--preserve-symlinks` over the staged layout resolves from the store's real paths, where a package's hoisted dependencies are not; it fails to load them, or loads what happens to be there. The README says how to run it.
- The listing's digests describe the store directories the driver compared at fetch, not the artifacts Bazel built from the same archives; the integration test holds the two equal on one host only, so equal listings across hosts do not by themselves prove remotely extracted artifacts equal.

Known limits:

- The layout is for one named platform, and `libc` must be named, so a layout for macOS cannot be given.
- A project that sets any `node-modules` linker setting, whose workspaces declare `bin`, or that names packages in `build`, cannot have a hoisted layout.
- Yarn's records are not in the layout.
- Staged by links, the layout resolves only under `--preserve-symlinks`, and a `.bin` entry's program that requires a file beside it runs only by its target.
- Changing `hoisted` runs the whole install again, without downloading.

## Deviations found while implementing

- The assembler first read its inputs without following links and refused the first file of the first package: darwin-sandbox stages each file of an input tree artifact as a link to it. (Superseded with the assembler.)
- An independent review found `linksUnder` passing over any file in a `node_modules`, scope or `.bin` directory, so a stray file dropped out of both layouts without a word; every such file but Yarn's two records in the root's `node_modules` is refused now, which `production` gets too.
- An independent review of the data layout found the digest's order ambiguous (a global sort of paths, which the witnesses' per-directory walk matched only for the fixtures' names) and the listing's fields unescaped; the digest is now the depth-first walk in UTF-8 byte order and every field JSON-escaped ("The listing, and what makes two hosts comparable").
- The copied tree failed on the consumer's remote executors (Evidence), and was replaced by data over the store artifacts ("Data over the store artifacts, not one tree"). With it went the assembler's uniform 0755 mode, the listing as a walk of the assembled tree, and built packages, now refused.

## Open Questions

- Whether any of the consumer's workspaces declares `bin`. If one does, the choice is between refusing (this design) and making Yarn link it in the copy, which needs the bin's file there.
