# Yarn rules for [Bazel](https://bazel.build)

`rules_yarn` delivers an exact [Yarn](https://yarnpkg.com) version to a Bazel
workspace and runs it with a Bazel-managed Node.js runtime, so nobody needs
Node.js, Yarn, or Corepack installed to run Yarn. It also installs a Yarn
project's locked dependencies as Bazel artifacts, every registry package
fetched by Bazel with a pinned integrity.

## Installation

In `MODULE.bazel`:

```starlark
bazel_dep(name = "parkrevil_rules_yarn", version = "0.2.0")
bazel_dep(name = "rules_nodejs", version = "6.7.5")

node = use_extension("@rules_nodejs//nodejs:extensions.bzl", "node")
node.toolchain(node_version = "24.21.0")

yarn = use_extension("@parkrevil_rules_yarn//yarn:extensions.bzl", "yarn")
yarn.distribution(version = "4.18.0")
use_repo(yarn, "yarn")
```

Bazel 8.3.0 or newer. `parkrevil_rules_yarn` declares that, so an older Bazel
is turned away while the module graph resolves rather than failing inside the
ruleset.

`rules_nodejs` supplies the Node.js runtime toolchain. Pick the Node.js version
your project needs; the one above is what this ruleset is tested with.

### Pinning Node.js

`rules_nodejs` 6.7.5 has no digests for the version above; its newest are for
24.18.0. For a version it lacks, it downloads `SHASUMS256.txt` from nodejs.org,
which nothing pins, and trusts it. How often that happens depends on your
`MODULE.bazel.lock`:

- **Committed:** the lockfile holds the digests, and a build with the same Bazel
  does not download the list again. Another Bazel version may discard the
  lockfile's digests and download it anew. Before 8.5.0 Bazel also downloads it
  anew when it evaluates `rules_nodejs`'s extension again, for example after you
  add another `node.toolchain`.
- **Not kept,** as with `--lockfile_mode=off`: Bazel downloads the list whenever
  it evaluates the extension without an earlier result.

To pin the digests yourself, whatever the lockfile does, replace the
`node.toolchain` call above with one that names them. A second call beside it
changes nothing: `rules_nodejs` takes the first.

```starlark
node.toolchain(
    node_repositories = {
        "24.21.0-darwin_amd64": [
            "node-v24.21.0-darwin-x64.tar.gz",
            "node-v24.21.0-darwin-x64",
            "1462cb3b3046b815cf8ea436d3da450ec1a9f11dac7e5a46b0ada5305d7e8097",
        ],
        "24.21.0-darwin_arm64": [
            "node-v24.21.0-darwin-arm64.tar.gz",
            "node-v24.21.0-darwin-arm64",
            "bed7eea5325e1108f32ce5228ddd6a5f0f08a499ee42aa7442aea583702f6057",
        ],
        "24.21.0-linux_amd64": [
            "node-v24.21.0-linux-x64.tar.xz",
            "node-v24.21.0-linux-x64",
            "fd8e59d5a511510f6a298afb548f18c7d2b1be404d8b4a27d94fbe49f56cb2d6",
        ],
        "24.21.0-linux_arm64": [
            "node-v24.21.0-linux-arm64.tar.xz",
            "node-v24.21.0-linux-arm64",
            "6ad1325edbdb5649c379b75a237147a666c95d4f9ae8d340fef2d1575d289ad2",
        ],
    },
    node_version = "24.21.0",
)
```

They come from the version's
[`SHASUMS256.txt`](https://nodejs.org/dist/v24.21.0/SHASUMS256.txt). Node.js
publishes a signature beside it, which `rules_nodejs` does not check; check it
before you copy digests for another version. `rules_nodejs` then has digests for
these platforms alone, and fetching Node.js for another one fails. Add the others
if you build for them, or run `bazel fetch --all` or `bazel vendor`, which fetch
Node.js for every platform `rules_nodejs` knows.

### Before the module reaches the registry

`parkrevil_rules_yarn` is not in the
[Bazel Central Registry](https://registry.bazel.build) yet, so `bazel_dep`
alone will not resolve it. Until it is, add an override next to the
`bazel_dep` above. A release archive, which every release carries:

```starlark
archive_override(
    module_name = "parkrevil_rules_yarn",
    integrity = "sha256-...",
    strip_prefix = "rules_yarn-0.2.0",
    urls = ["https://github.com/parkrevil/rules_yarn/releases/download/v0.2.0/rules_yarn-v0.2.0.tar.gz"],
)
```

The integrity value for each archive is in that release's notes.
[`git_override`](https://bazel.build/rules/lib/globals/module#git_override) and
[`local_path_override`](https://bazel.build/rules/lib/globals/module#local_path_override)
work too; `local_path_override` is what [`e2e/smoke`](e2e/smoke) uses, with
`path = "../.."`, because it sits two directories below this repository's root.

An override only takes effect in the root module, so a module that depends on
`parkrevil_rules_yarn` cannot pass it on — every root module that ends up
depending on `parkrevil_rules_yarn` has to repeat it. That is the reason to
publish, and the reason this section exists.

### Upgrading from 0.1.0

0.1.0 was released as the module `rules_yarn`. From 0.2.0 the module is
`parkrevil_rules_yarn`, a user-prefixed name as the registry asked; the
repository and its release archives keep the name `rules_yarn`. To upgrade,
change:

- the `bazel_dep` name;
- the `module_name` of any override, an `--override_module` flag included;
- each label `@rules_yarn//…` to `@parkrevil_rules_yarn//…`.

The canonical names of the module's repositories change with it — for
example `rules_yarn++yarn+npm` becomes `parkrevil_rules_yarn++yarn+npm` — and
so do the runfiles and output paths built from them.

### Upgrading from 0.2.0

- The pin target moved into a repository of its own, so that it builds when
  a pinned file cannot be fetched: `bazel run @npm//:pin` becomes `bazel run
  @npm_pin//:pin`, and generally `@<name>//:pin` becomes `@<name>_pin//:pin`.
- Add the pin repository to the root module's `use_repo`, beside the install:
  `use_repo(yarn, "npm", "npm_pin")`.
- A project whose `.yarnrc.yml` lists Yarn plugins now fails to fetch, naming
  the attribute, until you enable the kind of plugin it lists
  (`local_plugins` or `external_plugins`; see [Project
  plugins](#project-plugins)), then run the pin target again.
- An install that loads Yarn plugins of the project reads each `package.json`
  whole, so any edit of one installs again, until you set `project_manifests`;
  see [What installs again](#what-installs-again).
- A checksum in `yarn.lock` that does not match its package, or a link inside a
  package, now fails the build of what uses the package, and no longer the fetch
  of the install. A checksum still fails the fetch for a patched package, its
  source, one named in `build`, and any package of an install that reads them all
  (with `production`, `hoisted` or a plugin of the project's); a link does for a
  patched package.
- A package holding two names that differ only by case or Unicode normalisation
  is refused on every platform. Delete one of them with a patch, as described
  under [Installing a project's dependencies](#installing-a-projects-dependencies).
- `yarn.install` no longer has `workspaces`: delete it. Yarn finds the
  workspaces itself; see [Workspaces](#workspaces).
- An install also downloads `@yarnpkg/core` from `registry.npmjs.org`, by a
  recorded digest. Where that host cannot be reached, point
  `--downloader_config` at a mirror.
- A `workspaces` pattern that passes through a symbolic link to a directory is
  refused, naming the link.
- `yarn.install` no longer has `patches`: delete it. The install finds the patch
  files in the lockfile. If a Yarn plugin of the project reads a patch file,
  name that file in `plugin_inputs`.
- An install without `yarnrc` now reads the `.yarnrc.yml` beside
  `package_json`, so its settings apply, and a Yarn plugin it lists is refused
  until enabled. When Yarn would read another one above it too, within the
  Bazel repository, the fetch fails, naming both; see
  [Installing a project's dependencies](#installing-a-projects-dependencies).

### Upgrading from an unreleased commit

For a project pinned to a commit of this fork, whose rules 0.2.0 does not have:

- `yarn_production_archive` no longer has `yarn`: delete `yarn = …` from each
  archive. The Yarn that made the install makes it.
- `yarn_declarations` with neither `srcs` nor `test_srcs` is refused, so a glob
  that matches nothing now fails.
- A target now fails when it holds a package that its target platform would use
  and that `supported_architectures` left out, where it built without it. Name
  that platform there, beside the host's, and for Linux its libc. A `yarn_run`
  built for Linux on a Mac, whose workspace holds such a package, needs both
  platforms, even where it writes only JavaScript; see
  [Installing a project's dependencies](#installing-a-projects-dependencies).
- A `yarn.lock` with a `checksum` on a workspace's own entry, left by an older
  Yarn or a merge by hand, is refused: Yarn drops it, and an install now fails
  when Yarn changes the lockfile it was given. Run `yarn install`, then
  `bazel run @<name>_pin//:pin`.
- Every package a build needs is extracted once more after the upgrade, with or
  without `production_cache`, because the action that extracts it changed. The
  installed files are the same, so what depends on them does not run again.
- A refused install, by a stale pin file for one, now fails its fetch, where some of
  its targets failed when built and the others were missing. `bazel query` of the
  `deps()` of a target that reaches it fails with it; see
  [When an install is refused](#when-an-install-is-refused).
- The pin target keeps the pins that `yarn.lock` still asks for, where it asked the
  registry for every package each time. After changing the registry, run
  `bazel run @<name>_pin//:pin -- --all`; see
  [Updating the pin file](#updating-the-pin-file).
- This module no longer brings in the `make` module and `rules_cc_autoconf`. If
  yours used either through it, add your own `bazel_dep`. Each package named in
  `build` is built once more, with the pinned GNU make.
- An install with `production_cache = True` also downloads and stores more; see
  [what it costs](#offline-production-archives).
- **Breaking:** an installed package is at
  `node_modules/.store/<key>/node_modules/<name>`, where it was at
  `node_modules/.store/<key>/package`; see [Store paths](#store-paths). Change
  anything that names the old path, such as a patch of a tool or a pattern in its
  configuration. `YarnNodeModulesInfo.layout_version` is now 2. Every package is
  extracted once more, and every script, test and declarations target that uses
  one runs once more. Paths are longer, which matters on [Windows](#windows).

### Differences from upstream

This is [manneskjur/rules_yarn](https://github.com/manneskjur/rules_yarn), a
fork of [parkrevil/rules_yarn](https://github.com/parkrevil/rules_yarn), whose
module name it keeps. Upstream's `main` was last compared on 2026-12-25, at
[`ee52fe7`](https://github.com/parkrevil/rules_yarn/commit/ee52fe7ccafc9c0bd4f95e38f6c5154554f01854),
which this fork contains. Upstream's releases, the archive above among them, do
not hold what this section lists. To use the fork, give a `git_override` with
`remote = "https://github.com/manneskjur/rules_yarn.git"` and a `commit`.

The fork adds:

- workspaces found by Yarn, a target for each, and links between them and to
  `link:` directories ([Workspaces](#workspaces));
- the project's own Yarn plugins, off until enabled
  ([Project plugins](#project-plugins));
- native modules built by Bazel, on Linux ([Native modules](#native-modules));
- [offline production archives](#offline-production-archives),
  [production closures](#production-closures) and a
  [hoisted layout](#hoisted-layout);
- `yarn_run` and `yarn_run_test`
  ([Running package scripts](#running-package-scripts));
- `yarn_declarations`
  ([Compiling TypeScript declarations](#compiling-typescript-declarations));
- installs that run again only for the fields of a `package.json` Yarn uses,
  and that download few of the packages
  ([What installs again](#what-installs-again)).

What it does differently, for a project that moves from upstream, is under
[Upgrading from 0.2.0](#upgrading-from-020).

## Usage

In a `BUILD.bazel` file:

```starlark
load("@parkrevil_rules_yarn//yarn:defs.bzl", "yarn_binary")

yarn_binary(
    name = "yarn",
    yarn = "@yarn",
)
```

Then run Yarn. Arguments after `--` go to Yarn unchanged, and Yarn runs in the
directory you invoked Bazel from:

```shell
bazel run //:yarn -- --version
bazel run //:yarn -- install
```

## Installing a project's dependencies

`yarn.install` turns a project's `yarn.lock` into Bazel artifacts that other
targets can take as inputs.

```starlark
yarn = use_extension("@parkrevil_rules_yarn//yarn:extensions.bzl", "yarn")
yarn.distribution(version = "4.18.0")
yarn.install(
    name = "npm",
    package_json = "//:package.json",
)
use_repo(yarn, "npm", "npm_pin", "yarn")
```

The `yarn.lock`, `yarn_pins.json` and `.yarnrc.yml` beside `package_json` are the
project's, unless `lockfile`, `pins` or `yarnrc` names another file. A missing
`yarn.lock` fails the fetch, and a project needs no `.yarnrc.yml`. Yarn also
reads a `.yarnrc.yml` in each directory above the project, and the install takes
one file. So one between the project and the root of its Bazel repository, the
directory of `MODULE.bazel`, fails the fetch, naming it, until you put what the project needs into one file and name
that in `yarnrc`. Those above that root are never read,
since most are the host's: a project that takes settings from one has to name a
copy inside the repository. A file named in `yarnrc` is the only one read, so
others that your own Yarn merges in are ignored. A `lockfileFilename` that names
another lockfile than the install's is refused.

The pin file need not exist yet; the pin target, in a repository of its own
named after the install, writes it:

```shell
bazel run @npm_pin//:pin
```

Commit it beside `yarn.lock`, and run the same command whenever the lockfile
changes; see [Updating the pin file](#updating-the-pin-file). `@npm//:node_modules` is then the installed tree, and each direct
dependency has a target of its own holding only what it needs, as in
`rules_js`: `@npm//:node_modules/react`, a scope's `@npm//:node_modules/@babel`,
and a workspace's `@npm//:packages/app/node_modules/react`. Depend on the
narrowest one: Bazel then extracts, stages and hashes only those packages.

What it guarantees:

- **Every registry package is fetched by Bazel** with the SHA-512 integrity the
  pin file records — the registry's published digest, taken when you pinned,
  or, for a registry that publishes none, the digest of the bytes it served
  then; the pin target names those packages when it asks for them.
  That puts the packages in Bazel's repository cache, and makes `--distdir`,
  `--downloader_config` and `--credential_helper` apply. A
  private registry's credentials reach Bazel through a credential helper,
  or through `.netrc` (`$NETRC`, or `~/.netrc`), which each download reads
  as `http_archive` does.
- **The installed versions are exactly the lockfile's.** A lockfile that would
  have to change, or a pin file that does not match it, fails the fetch with
  what to do (see [When an install is refused](#when-an-install-is-refused)). A package that does not match the checksum `yarn.lock` records
  fails the action that builds it, and an archive that holds it, naming the
  package and both checksums; a patched one, its source, one named in
  `build`, or any in an install that reads every package (see below) fails the
  fetch.
- **Yarn lays the packages out, offline.** The selected Yarn runs on the
  Bazel-managed Node.js against a loopback server that serves only
  verified tarballs, with stand-ins for the rest in its cache (see below), so peer dependencies, `packageExtensions` and patches —
  your own and Yarn's built-in ones — work as Yarn does them. Yarn sees none of
  the host's configuration, and nothing from your `.yarnrc.yml` but
  `packageExtensions`, `enableTransparentWorkspaces`, `defaultProtocol`,
  `compressionLevel`, `pnpmInstallConcurrency` and `taskPoolConcurrency`, and
  the plugins it lists when you enable them (see
  [Project plugins](#project-plugins)): no proxy or network setting reaches
  it, and a project that lists a plugin fails to fetch until you do.
  The two concurrency settings hold for the install, and where the pin target
  resolves the project to record plugins' requests, not for scripts or archives;
  one set from an environment variable is left at Yarn's default, which the
  fetch says. A
  plugin you enable is trusted code: the install gates only the network
  requests it makes through Yarn's own `httpUtils`.
- **What is checked is what Yarn reads.** The lockfile, each resolution and
  patch, the cache key, which packages are fetched for the declared
  architectures, the pnpm layout the install builds its targets from and each
  workspace's scripts are read by the selected Yarn itself, through the API
  Yarn gives its plugins: `rules_yarn`'s own plugin, which the install's
  configuration lists, runs inside that Yarn before the install, to check the
  project and resolve it from the lockfile alone, and after it, to report
  where each package was laid out, every dependency link held to the one
  Yarn's model of the project gives it, and each workspace's scripts. The
  project's workspaces are the ones Yarn itself discovers (see
  [Workspaces](#workspaces)). Neither Yarn's private records (its install state,
  `node_modules/.package-map.json`) nor a copy of Yarn's code decides them,
  nor which build Yarn would run for a package named for building;
  the `production` and `hoisted` layouts are still read from Yarn's
  node-modules records (`.yarn-state.yml`). If the plugin is missing, cannot
  be loaded or reports nothing, or the tree on disk is not the one Yarn laid
  out, the fetch fails, saying so; the last of these, the link check, can be
  turned off (see [Link check](#link-check)).
- **No dependency build script runs**, whatever `dependenciesMeta` says. A
  package named in `build` has its native module built by node-gyp in a Bazel
  action instead; see [Native modules](#native-modules).
- **Each package is its own artifact**, and each link between packages a
  symlink artifact, in Yarn's isolated `pnpm` layout, so the tree is cached
  package by package and needs no network to use. A package is built from its
  pinned tarball by an action of its own, with the program Yarn itself makes a
  package's files with, and only a patched package is kept as an archive of
  the tree Yarn made of it.
- **Fetching an install downloads little.** `yarn.lock` says where Yarn puts
  each package, so Yarn's cache is given a stand-in for most: a
  `package.json` of the name and version alone. The install itself downloads
  the sources of patched packages, those named in `build`, and any package
  `yarn.lock` should have a checksum for and has none. It downloads every
  package where Yarn reads them all: with `production` or `hoisted`, and with a
  plugin of the project's, whose code may read any file.
- **The log says what an install downloaded and took**: one line,
  `yarn.install(name = "npm") downloaded … of … packages, and took …`, with
  why, where that is every package, and the time of each phase and of each step
  Yarn times. The time starts once the tarballs are fetched, and a failed
  install has no such line. No file of the install repository holds a time.
- **An unchanged install runs Yarn once.** The install repository is kept in
  Bazel's repository contents cache (under `--repository_cache`, on by
  default), so another output base, or a checkout at another path, sharing
  that cache reuses it without running Yarn when nothing it read has changed:
  the declaration, the project's files it names or finds, the patches the
  lockfile applies, every place a `.yarnrc.yml` is looked for, every workspace's `package.json` and the
  directory listings and paths a workspace could appear through (see
  [Workspaces](#workspaces)), the project plugins' files and paths, the
  pins file and the tarballs and files it pins,
  the Yarn bundle, Node.js, js-yaml and the ruleset's own programs.
  Its key holds the host's system and CPU, on Linux its libc, and whether the
  output base's file system tells names apart by case, so another host
  installs its own, and `supported_architectures` keeps its meaning and its
  default, the host's. A failed install is not kept, nor is one on a Linux
  host whose libc `/usr/bin/ldd` does not name while libc is left to the
  host's.

The patch files the lockfile applies are inputs of the install; one that is
missing, or outside the project, fails the fetch, naming it.
Platform-specific packages are installed for the host unless `supported_architectures` names others, with Yarn's meaning:
`os`, `cpu` and `libc` each a set, so naming two systems and two CPUs admits
all four combinations.

Of an optional package for a platform the install does not name, Yarn lays out
a directory holding only a `package.json`. So when the target platform is one
the package is for, each target that holds the package fails when it is built,
naming the package, the platform and `supported_architectures`; the others build.
A build for Linux on a Mac fails this way where `supported_architectures` is left
out, rather than give a tree with the Mac's `esbuild` in it. Name every platform
you build for beside the host, which `current` names, and the libc of the Linux
you build for, since a Mac has none:

```starlark
supported_architectures = {
    "cpu": ["current", "x64"],
    "libc": ["current", "glibc"],
    "os": ["current", "linux"],
},
```

- This holds for a `yarn_run` or `yarn_declarations` too, which takes the target
  platform's tree though its action may run on another, even where what it writes
  is the same for every platform. Name both, so that the tree has the packages of
  the platform the action runs on as well.
- It holds for a package the project could do without, such as `fsevents` in a
  build for macOS on Linux: Yarn does not say which those are.
- A package that excludes a platform, with `"os": ["!linux"]`, Yarn leaves out of
  an install that names that one, for its other platforms too. A target that holds
  it then fails for those, saying so: give each platform an install of its own.
- A project with no optional package for some platforms only needs none named.

Known limits of that check:

- It cannot see the target's libc, which no constraint of `@platforms` names:
  where the install has one for Linux, named or the host's, a package left out
  for being for another does not fail a target.
- It needs an `os` and a `cpu` constraint of `@platforms` on the target platform
  that Node.js has a name for. Without either one, a target that holds any left
  out package fails, unless it was left out for its libc alone.

Not supported yet, each refused with its reason: dependency resolution through
`git:`, `exec:`, `file:`, `portal:` or tarball URLs, or through `link:` to a
directory outside the project or to the declaring workspace or one of its
ancestors; registries whose
tarballs are not at the conventional path; packages containing symbolic links,
or two names that differ only by case or Unicode normalisation, which a file
system may take for one; and Yarn 1 lockfiles. Where only a file stands in the
way, delete it with a patch: `yarn patch <package>`, remove the file from the
directory that names, and `yarn patch-commit -s` that directory. The project's `nodeLinker` is not carried: the packages
are always laid out with Yarn's isolated `pnpm` linker, whatever the project
uses locally, so a project that relies on Plug'n'Play's resolution gets a
`node_modules` tree instead. A workspace's own `package.json` scripts run as
Bazel actions and tests through `yarn_run` and `yarn_run_test`; see
[Running package scripts](#running-package-scripts).

### Updating the pin file

`bazel run @npm_pin//:pin` keeps the pin of each package `yarn.lock` still has at that
version, and asks the registry only for the others. It says how many of each, and names
each pin it does not keep because it is malformed or its URL may carry a credential. What a
project's Yarn plugins need is pinned afresh every time.

```shell
bazel run @npm_pin//:pin -- --all
```

This asks for every package again. Without it, a pin that is well formed is kept even
if it is wrong. Use it:

- after changing the registry: a kept pin keeps its old URL;
- when an install or a build says that a package does not match its pinned digest, or
  the checksum in `yarn.lock`, and you trust what the registry serves now;
- after any doubt about a package whose entry in `yarn.lock` has no `checksum`.
  **For such a package the pin is the only integrity check.** Yarn leaves the checksum
  out for packages limited to some platforms by their `os`, `cpu` or `libc`, if they are
  optional or have peer dependencies. For a package with a `checksum`, a wrong pin fails
  the build of what uses it, since its files do not match.

**After a merge conflict** in `yarn.lock` and the pin file, resolve `yarn.lock` first,
with `yarn install --mode=update-lockfile`; a plain `yarn install` works too. Then take either side's pin file whole and update it:

```shell
git checkout --ours yarn_pins.json
bazel run @npm_pin//:pin
git add yarn_pins.json
```

**A bot that updates `yarn.lock`** needs the pin file updated in the same change:

```shell
bazel run @npm_pin//:pin
git add yarn_pins.json
git diff --cached --quiet || git commit -m "Update the pin file"
```

Now and then, it can also check the pins that were kept: this fails if the registry's
answer for any package, or anything a Yarn plugin needs, differs from its pin.

```shell
bazel run @npm_pin//:pin -- --all
git diff --exit-code HEAD -- yarn_pins.json
```

CI needs no check of its own that the pin file is current: a stale one fails the
install, before any package is downloaded.

### When an install is refused

Whatever the reason, fetching the install fails, and each of its labels gives it. A
pin file that is out of date says:

```text
yarn.install(name = "npm") cannot install the project: yarn_pins.json does not match yarn.lock. Run `bazel run @npm_pin//:pin`. 5 packages differ: @fx/scoped (locked 1.0.0, not pinned), gone (pinned 1.0.0, not in yarn.lock), left (locked 1.0.0, pinned 0.9.0) and 2 more
```

Bazel gives the message again for each target that needs the install, so it is kept
short. What it leaves out, such as the rest of Yarn's output, is printed once in the
same command, as a `DEBUG` line before the first error. An
`--ui_event_filters` that leaves out `debug` leaves it out too.

Nothing else is affected: other targets build, and the pin target works. So does
`bazel query //...`, but not for a package whose `BUILD` file loads
`@npm//:production.bzl`. `bazel query` for the `deps()` of a target that reaches the
install fails; `--keep_going` gives the rest.

Bazel keeps no failed fetch, so each command that needs the install tries again until
it is mended, repeating what comes before the refusal. Stale pins are found before Yarn
installs. A refusal found at the end of an install, such as Yarn failing on a
`production` closure, repeats the whole install each time, which is slow for a
large project. Downloads stay in Bazel's repository cache.

### Workspaces

The project's workspaces are not listed anywhere in the declaration: the
selected Yarn discovers them from the root `package.json`'s `workspaces`
field, in the directory of `package_json`, exactly as `yarn workspaces list`
does — any glob that field allows, a workspace's own `workspaces` included —
through `rules_yarn`'s plugin, which reads none of your configuration
(`.yarnrc.yml`, its plugins, `YARN_*` variables) to do it, only the
manifests and `yarn.lock`, so a lockfile Yarn cannot read fails discovery
with Yarn's reason, or, when only `yarn.lock` changed since, the install with
the same one. Each workspace has its targets, `production` names them
by directory, and they are what Yarn installs.

Adding, removing or moving a workspace is seen by the next build, and so is an
edit of its `package.json`; what that then installs again is under [What
installs again](#what-installs-again). Every place a workspace could appear is
watched, and a change there discovers the workspaces again, which starts Yarn
once and downloads nothing. For each pattern, after expanding its
braces as Yarn's glob (fast-glob) does: the directories its literal leading
segments name are followed one by one, each watched for appearing if it does
not exist; from there, the listing (names only, not contents) of each
directory a glob segment could enter is watched, down to as many levels as
the pattern has, and every level under a `**`; and each directory the
pattern could match has its `package.json` watched, whether or not it
exists. So `packages/*` watches the listing of `packages` and each
`packages/<name>/package.json`, and `plugins/*/*` the listings of `plugins`
and of each directory in it.

What that costs:

- Adding or removing any entry in a listed directory discovers again, even a
  file, since the listing changes. For `packages/*` that is only entries
  directly in `packages`; for `packages/**` it is any entry anywhere in the
  tree, outside the directories named below.
- A file in a listed directory is watched too, so that it becoming a
  directory of the same name, which leaves the listing as it was, is seen.
  At a level the glob only matches (`packages/README` for
  `packages/*`), that is its `README/package.json`, and editing it does
  nothing; at a level the glob enters (every level of a `**` pattern, and all
  but the last of `plugins/*/*`), it is the file itself, so editing it
  discovers again. Under `packages/**` that is every file in the tree: prefer
  patterns of fixed depth.
- Names starting with `.` are skipped where the pattern's segment could not
  match them, as Yarn's glob, which runs without `dot`, skips them: so writes
  inside `.next` or `.turbo` do nothing, though creating or removing such
  a directory in a listed one changes that listing. `node_modules`, `.git`
  and `.yarn` are skipped too, as Yarn's glob ignores them, except where it
  does not: a pattern that names one among its literal leading segments
  (`node_modules/*`) is followed into it, and one below a segment starting
  with `.` (`.cache/node_modules/x` for `.cache/*/*`) is entered, as Yarn's
  glob enters it.
- A symbolic link to a file inside the project is treated as a file, and
  watched as one; a dangling link is watched for its target appearing.

Editing a workspace's own files discovers nothing again, unless a `**`
pattern reaches them.

Fetching fails, naming the cause, when Yarn cannot read the workspaces, when
Yarn takes a workspace outside the project, when a `workspaces` pattern, or
one of its brace alternatives, is absolute, reaches outside the project or
goes up after a glob, and when a symbolic link to a directory, or to a file
outside the project, is anywhere a pattern could pass through — a literal
leading segment, an entry of a listed directory, a literal segment after a
glob: Yarn's glob follows links, but the install does not, so it could not
see what one leads to change. Such a failure is not kept, so the next build
discovers again, whatever was fixed.

### What installs again

An install that loads no Yarn plugin of the project reads each workspace's
`package.json` through a projection that holds only the fields Yarn resolves,
links and lays a project out by:

`bin`, `cpu`, `dependencies`, `dependenciesMeta`, `devDependencies`,
`installConfig`, `languageName`, `libc`, `name`, `optionalDependencies`, `os`,
`packageManager`, `peerDependencies`, `peerDependenciesMeta`, `resolutions`,
`version` and `workspaces`.

An edit of one of them installs again, and builds the project's [offline
production archives](#offline-production-archives) again. An edit of any other,
such as `scripts`, `exports` or `sideEffects`, does neither. Nor does one of the
file's white space or of the order of its top-level fields. The order inside a
field is kept, so reordering `dependencies` installs again. `yarn_run` and
`yarn_run_test` have the whole file, so a script's edit runs it again,
and a new script can be named by the next build.

A Yarn plugin of the project may read any field, and neither Yarn nor the plugin
says which. So an install with `local_plugins` or `external_plugins` reads each
`package.json` whole, and any edit of one installs again and builds the archives
again. When you know what the plugins read, ask for the projection and name the
fields it lacks, if any:

```starlark
yarn.install(
    name = "npm",
    local_plugins = True,
    project_manifests = True,
    manifest_fields = ["backend"],
    # ...
)
```

The install, the pin target and the archives then see those fields as well, and
an edit of one installs again. A plugin that reads a field you did not name
finds it missing, as in a `package.json` without it. To give a plugin a workspace's whole `package.json`, name the
file in `plugin_inputs`. Any edit of that file then installs again, and an
archive takes a manifest given for that workspace whole too.

### Project plugins

A project whose `.yarnrc.yml` lists Yarn plugins under `plugins` — such as the
plugin [Backstage](https://backstage.io) publishes, which gives `backstage:^` its
meaning — fails to fetch,
naming the attribute to set, until you enable the kind of plugin it lists.
Both kinds are off by default. Enabling either means trusting the plugins'
code, with the network included: it runs in the install's repository rule,
which Bazel does not sandbox (see [What the gate does not
isolate](#what-the-gate-does-not-isolate)).

```starlark
yarn.install(
    name = "npm",
    # ...
    local_plugins = True,
    # The files the plugins read, if any.
    plugin_inputs = ["//:backstage.json"],
)
```

Which plugins a file lists, and of which kind, follows what Yarn 4.18.0 does
with each entry (`Configuration.find`), read by the selected Yarn itself: an
entry is a path or a mapping with `path`, `spec` and `checksum`; its path is
resolved against the file's directory; a file there is loaded as it is, and
only a missing one is downloaded from `spec`. An entry Yarn skips as a legacy
plugin is skipped. `plugins` that is not a list, as when a conflict marker
wraps it, loads nothing.

- **Local** (`local_plugins`): the path is inside the project and the file is
  there — what `yarn plugin import` leaves under `.yarn/plugins` for you to
  commit. The file is an input of the install.
- **External** (`external_plugins`): the path is inside the project and no
  file is there, so Yarn would download it from `spec`, an http(s) URL. The
  pin target pins that URL by the SHA-256 of what it serves, and the install
  takes the file through Bazel's downloader and repository cache, putting it
  where Yarn would have downloaded it to; nothing is fetched live. Its path in
  the checkout is watched either way.

With `external_plugins` on, the pin target pins what every entry's http(s)
`spec` serves, which is what a clean checkout's Yarn would download, a local
plugin's included, and warns when a local plugin's file is not that, or when
it cannot download a local plugin's `spec` (an install that needs that pin
then names it and the pin target). Yarn writes what it downloads into the
checkout whenever you run it there, so a plugin kept out of version control
has a file wherever Yarn has run: a local plugin
whose file is byte for byte the pinned download of its `spec` is that
download, and `external_plugins` loads it too. A committed plugin whose
`spec` now serves something else, as a moving tag such as Backstage's
`v1/tags/main/yarn-plugin` comes to, is a plugin of its own, which only
`local_plugins` loads. A pinned download is fetched only when the install
uses it — an external plugin's under `external_plugins`, a local plugin's
when `external_plugins` alone compares the file with it — so a tag that has
moved since the pin breaks no install that does not need it. One that is
needed and that Bazel cannot fetch by the pinned SHA-256 — its URL now
serving other bytes, the host unreachable, or downloading disabled with the
file in no repository cache or distdir — fails the fetch, naming the URL,
the pinned digest, the pin target, and which of those it is: the URL is
downloaded once more without the digest, for the message alone, its bytes
hashed and discarded. Nothing is kept, so the next build tries again. The pin target is in a repository of its own, `@<name>_pin`,
that depends on no pinned file, so it still builds, and running it repairs
a stale pin.

An entry's `checksum`, Yarn's SHA-512 of the plugin, is checked by Yarn's own
function for either kind, and a plugin that does not have it fails the fetch.
Yarn itself checks it only on a download; a committed plugin that differs
from its entry was changed after it was imported. Fetching also fails, whatever
the attributes, for an entry whose path is outside the project, which Yarn
would load from, or download to, a file the install cannot declare; for an
entry Yarn could not load, or a directory at its path; and, before any
install, for a setting of a project plugin that `.yarnrc.yml` sets, since only
the settings above are carried and the plugin would run without it.

The install's Yarn loads the enabled plugins as Yarn loads them, in the
file's order, after `rules_yarn`'s own plugin, in every run that reads the
project: the plan, the install, production closures and the hoisted layout.
Each request a plugin makes through Yarn's `httpUtils` with the install's
configuration, as the Backstage plugin's request for its release manifest
is, passes through `rules_yarn`'s plugin by Yarn's published
`wrapNetworkRequest` hook, and is answered only from the pin file:

- The pin target records the requests made while the selected Yarn resolves
  the project from its lockfile — where a plugin's `reduceDependency` runs —
  under exactly the install's conditions: in a copy of the project staged as
  the install stages it, with the install's settings, the settings it
  carries from `.yarnrc.yml`, and its environment, none of yours. So a
  request is recorded as the install will make it, even when your
  environment would point the plugin elsewhere (the Backstage plugin's
  `BACKSTAGE_VERSIONS_BASE_URL`). Only `rules_yarn`'s recorder reaches the
  network, with your Yarn's transport settings for the checkout — its
  proxies, certificate authority, client certificate, strict TLS, per-host
  network settings and plain-HTTP hosts — and nothing else of yours; the
  plugin downloads above are made the same way.
- It then checks the recording as the install's plan would use it: Yarn
  resolves again, in a fresh copy, answered only from what was recorded.
  Every recorded request is pinned, by URL and the SHA-256 of what it
  returned, under `requests`. One the check makes again is required: the
  install fails to fetch when Bazel cannot fetch its answer. One the check
  does not make again (a fallback raced against a slow answer) is pinned
  too, since the install's run may make it, but marked `optional`: Bazel's
  failure to fetch its answer fails nothing, and the install refuses a
  request for it, naming the URL, why Bazel could not fetch it, and the
  `bazel fetch --force --repo=…` that fetches it again, Bazel keeping that
  outcome until then. A request the check
  makes that was not recorded — one that failed while recording, even
  when the plugin recovered from it, as the Backstage plugin goes on with
  its GitHub fallback — fails the pin, naming it and why it failed, since
  the install would refuse it; run the pin target again once it succeeds.
  A request a plugin starts after Yarn finished resolving, which Yarn does
  not wait for, fails the pin too.
- As a short-term reproducibility check, each recorded URL is then
  downloaded once more through Yarn's own client, a plain `GET` with your
  transport settings and no header of Yarn's or a plugin's. It is not
  Bazel's fetch, which the install makes later with Bazel's client and
  settings; it only shows an answer that changes from one request to the
  next. A URL that returns other bytes then, or different bytes to two
  requests while recording, fails the pin, naming it, since the install
  fetches each answer by its SHA-256. A download that fails then — a rate
  limit, say — says nothing of the answer: the pin fails, saying it was a
  transport failure, and running the pin target again is the remedy.
- A request whose URL may carry a credential is refused rather than written
  to the pin file, which is committed: one with a user name or password;
  one with a query or fragment parameter whose name, decoded until it is
  stable, holds anywhere one of the words `auth`, `bearer`, `cred`, `jwt`,
  `key`, `pass`, `pwd`, `secret`, `session`, `sig` or `token`
  (`access_token`, `apitoken`, `clientsecret`, `X-Amz-Signature`, `apiKey`,
  and also `monkey` or `passage`: the match fails closed, so such a URL
  needs another; a value, as in `?text=author:x`, is not looked at); and one
  holding, anywhere, as written or however often escaped, the value of one of your secret
  settings — every setting Yarn declares a secret (`SettingsType.SECRET`),
  at the top level or within a map or shape setting such as `npmScopes` and
  `npmRegistries`, a plugin's own included, read with the project's
  admitted plugins loaded, and the password within an `npmAuthIdent` and its
  base64; and one escaped more than 16 times over. The check applies to plugin
  `spec`s and package tarball URLs too. It is best-effort, and does not see:
  - a credential that is none of your secret settings, elsewhere in a URL;
  - a secret encoded in another way than by percent-escapes, apart from the
    base64 of an `npmAuthIdent`;
  - a secret in the host's name, in lower case or as punycode;
  - a secret in another case, where a server compares without case;
  - a secret in another Unicode normal form, NFD for NFC or the reverse;
  - in a message Yarn itself writes, part of a secret in a URL's path, since
    Yarn is not told which values are secret.

  Bazel's downloader authenticates through a credential helper
  (`--credential_helper`) or `.netrc` instead.
- A request that is not a plain `GET` without a body or headers of its own is
  refused too: no pinned file can answer it.
- Every URL a message or warning of the pin target or the install shows is
  without a user name and password, and its whole query and fragment when a
  parameter's name there may name a credential, one of those words. The pin
  target also hides every value of your secret settings, as written or however
  often escaped, in those URLs and anywhere in a message it fails with. The
  limits:
  - The install does not read those settings, so it cannot tell a token in a
    URL's path, and shows it.
  - In a user name or password, escape a `/`, `?` or `#`. Where a URL with one
    unescaped still reads as a valid URL, as `https://user:12/x@host/` does, a
    part of the user name or password is taken for the path, and shown.
  - A query parameter whose name does not suggest a credential, as in `?t=abc`,
    is shown in a plugin's `spec`. In a message about a pinned download no
    query is.
  - The pin target refuses to write a URL that may carry a credential. If you
    write one into the pin file by hand, Bazel's own messages about downloading
    it show it whole. That includes a pin the build no longer uses, where one it
    does use has the same SHA-256 and a URL that differs only in what messages
    hide: Bazel may try both. Running the pin target drops it.
- The install fetches each through Bazel's downloader by that SHA-256, and the
  hook answers exactly those URLs with those bytes, an optional one only
  when Bazel could fetch it. Any other request is
  refused, and fails the fetch naming the URL and the pin target, even when
  the plugin that made it goes on without it — in the install, a production
  focus or the hoisted run alike. A request to the install's own loopback
  registry passes as before.

A request a plugin makes only while Yarn fetches or links, not while it
resolves, is not recorded, and is refused; one whose URL differs from run to
run fails the pin target's check, or, if it happens to repeat then, is
refused by the install. Files a plugin reads from the project, such as the Backstage
plugin's `backstage.json`, or a patch file, go in `plugin_inputs`, each a source file of the
project named by its own label: Yarn publishes no way to learn which files a
plugin reads, and a repository rule reads only source files, so a directory,
a `filegroup` or another rule, or a file outside the project, fails the
fetch naming the attribute. The pin target stages the project with the
install's own code, so it refuses such a file, a missing lockfile
and a workspace the install cannot watch alike, with the same message. A file a plugin reads that is not listed is
missing in the install's copy of the project, and a plugin that goes on without
it gives an install that says nothing of it. So is, with
`project_manifests`, a `package.json` field that is neither one an install reads
nor in `manifest_fields` ([What installs again](#what-installs-again)). The project's plugins are not
loaded by `yarn_run` and `yarn_run_test`.

The pin target holds to the same attributes. With neither on it downloads
and runs none of the project's plugins and pins nothing for them; when the
install would refuse a listed plugin, it records no request and says why.
It never runs Yarn in your checkout: it reads your settings for the checkout
— registries and their authentication for the lockfile's packages, the
transport settings above, and your credential settings — through Yarn's
`Configuration.find`, from a Yarn started in a scratch directory with your
environment, loading no plugin the checkout's rc files list, so none runs
or is downloaded there. When the install would load every plugin the
project lists, the registry is asked with them loaded, from the files the
install loads them from, so that a plugin that authenticates registry
requests does so for the pin target too. It writes nothing to the checkout
but the pin file. That Yarn starts as any `yarn` you run does, so the
plugins your home `.yarnrc.yml` lists, and those your `YARN_PLUGINS` names,
which must be absolute paths, run in it. One of yours with the name of one
of the project's plugins is refused, since Yarn keeps the first plugin of a
name and would skip the project's without a word. A temporary directory
inside the checkout, or with any other rc file above it — `.yarnrc.yml`, or
the name your `YARN_RC_FILENAME` gives — whose plugins would run too, is
refused: set `TMPDIR` elsewhere. Yarn reads its environment variables
without regard to case, and so does the pin target, for `YARN_PLUGINS` and
`YARN_RC_FILENAME` alike.

#### What the gate does not isolate

The hook sees only the requests a plugin makes through Yarn's `httpUtils`
with a configuration that loaded `rules_yarn`'s plugin, as the install's
does. A plugin that reaches the network another way — Node's `http`,
`https` or `net`, the global `fetch`, a child process, or `httpUtils` with
a configuration of its own (`Configuration.create`) — is not stopped, in
the install or when the pin target records, and a plugin can read and write
any file the repository rule can, since Bazel does not sandbox repository
rules. Enable only plugins you trust as you trust the rest of your build.

Nor does the gate isolate the pin target. The project's plugins that the
install admits are loaded when the pin target asks the registry for the
lockfile's packages and reads your secret settings, from a Yarn started with
your full environment: they run with your environment variables, your home
`.yarnrc.yml`, your credentials and your network, ungated, and can read or
send any of them. The recording runs under the install's conditions, but
the plugins' code still runs as you. Running the pin target is running the
project's plugins as yourself.

### Store paths

Each package is a directory at `node_modules/.store/<key>/node_modules/<name>`,
with the links to its dependencies beside it. `<key>` is the name Yarn's `pnpm`
linker gives the package's directory in the store. This is the convention of
[pnpm](https://pnpm.io/symlinked-node-modules-structure) and
[rules_js](https://github.com/aspect-build/rules_js/blob/v3.6.1/npm/private/npm_package_store.bzl),
`<store>/<key>/node_modules/<name>`, because tools read a package's name from its
path, as what follows the last `node_modules`. `require-in-the-middle`, on which
OpenTelemetry's instrumentation is built, is one. At the path Yarn's own `pnpm`
linker uses, `<store>/<key>/package`, the name it reads is `.store`: a hook for
every package is never called, nor is one for a file inside a named package, and
nothing says so.

The install is Yarn's, and the [link check](#link-check) holds it to Yarn's model
first; only the place of each package's directory in the store then changes. A
package still finds itself by its own name, and what neither it nor the project
declares is still not found.

One kind of package stays at `<store>/<key>/package`: one that depends on another
package under its own name, such as another version of itself. That one's link has
the name, and so the place, that the package would have. `yarn.lock` alone
decides which packages these are, and no option changes it. A tool that reads
names from paths does not see their files.

### Link check

After Yarn installs, `rules_yarn`'s plugin reads every dependency link from
disk, which is the tree Node.js resolves through, and holds each to the link
Yarn's model of the project gives it: each package's dependencies as Yarn
resolved them, at the place Yarn's linker reports for each package. A link
that is missing, points elsewhere, is not a link, or is one Yarn does not give
fails the fetch, naming each.

Yarn publishes the dependency graph, but not where the `pnpm` linker writes
the links for it, so the check encodes three conventions of that linker, read
in Yarn 4.18.0: a package's links are in the `node_modules` beside its store
directory (`node_modules/.store/<slug>/node_modules`, beside
`node_modules/.store/<slug>/package`); a package that is not a workspace and
does not depend on its own name has a link to itself; and a workspace's
peer-dependency instance shares its workspace's links. A Yarn release that
changes any of them would fail every fetch with the check on, though its tree
is its own. Then, and only then, turn it off:

```starlark
yarn.install(
    name = "npm",
    # ...
    verify_links = False,
)
```

Off, the links on disk are taken as they are. Everything else is still
refused: an entry in a `node_modules` that is not a link, a link to anything
but an installed package, a workspace or a `link:` directory, a package outside
`node_modules/.store`, and every check
made before Yarn runs. Changing `verify_links` runs the install again.

### Native modules

On Linux, `build` names packages whose native module Bazel builds:

```starlark
yarn.install(
    name = "npm",
    build = ["better-sqlite3"],
    ...
)

# The C/C++ toolchain the build uses; see the known limits for others.
bazel_dep(name = "llvm", version = "0.8.27")
register_toolchains("@llvm//toolchain:all")
```

On Bazel 8, the `llvm` toolchain also needs `common
--experimental_cc_static_library` in your `.bazelrc`, as its own sets.

Every installed version of each named package, patched or not, is built by
running the package's own locked node-gyp — the one Yarn adds to its
dependencies — as `node-gyp rebuild --release`, in an action whose Python is
rules_python's, whose `make` is a pinned GNU make
([or yours](#another-make-or-a-platform-with-musl)), whose compiler,
linker and archiver come from the registered C/C++ toolchain, and whose
headers are the Node.js toolchain's. The package's own install scripts never
run, so `prebuild-install` downloads nothing. The built package then takes
the unbuilt one's place in every target that holds it, keeping what gyp put
in `build/Release` but not its object files, static libraries, dependency
files or Makefiles.

Which build a named package has is Yarn's decision, taken from the
selected Yarn as its `pnpm` linker makes it: the lifecycle scripts Yarn
would run, as Yarn reads the manifest (a script that is not a string is
dropped, as Yarn drops it), or Yarn's own `node-gyp rebuild` for a package
with a `binding.gyp` and no `install` script. The project's
`dependenciesMeta` applies, a name in `build` standing for `built: true`.
Whether Yarn would build it for an architecture is decided for each
architecture `supported_architectures` declares, with Yarn's own
compatibility test, not for the host.

A named package is refused, with the reason, when it is not installed, is a
workspace or a `link:` directory, or has no locked node-gyp; when it is not
compatible with every architecture `supported_architectures` declares (a
package for `x64` alone in an install supporting `arm64` too), naming them,
since the build does not choose among targets; when Yarn would skip its
build (the project sets `built: false`), with Yarn's reason; when
it has no `binding.gyp`; or when what Yarn would run is more than the build
runs: a `preinstall` or `postinstall` script, or an `install` script other
than `node-gyp rebuild` or `prebuild-install || node-gyp rebuild` with no
node-gyp flag but `--release`. A script that does more would be built
without that step. How the build runs is `rules_yarn`'s own: Yarn runs a
build only inside a running Yarn with the project, which an action does not
have.

With no package named, the install uses no C/C++ or Python toolchain at all.

Known limits:

- Linux on x86_64 or aarch64 only, and only on an execution platform of the
  target's operating system and CPU, since node-gyp builds for the Node.js that
  runs it. Bazel takes such a platform when one is registered, wherever it is
  in the list, and you register nothing else for it: on macOS, with a Linux
  remote executor's platform registered and `--platforms` naming one like it,
  the build runs there. That rests on how Bazel ranks execution platforms, by
  how many of an action's optional toolchains each has
  (`countToolchainsOnPlatform` in its `ToolchainResolutionFunction.java`, read
  at 8.3.0 and 9.2.0), which its documentation does not promise; a test checks
  it on both versions. When none is, a target that holds a package named for
  building fails when it is built, naming the package, the target platform and
  what to do. So does a build for Linux arm64 whose only Linux executors are
  x86_64. The others build, so work that reaches no native module goes on.
- That execution platform needs a registered C/C++ toolchain that runs on it
  and builds for it. Without one, a target that holds a package named for
  building fails, and the others build.
- That platform is one with glibc, 2.17 or later, unless you register a make for
  it; see [below](#another-make-or-a-platform-with-musl).
- For any other platform, macOS included, Bazel skips each target that depends
  on one that holds a package named for building, whatever it uses of it. The
  platform is the one the target is built for, which for a tool the build runs
  is the execution platform. `bazel test //...` leaves such a target out, and
  asking for it by name is an error that names the target it is incompatible
  through. So a build started on macOS for remote Linux executors must say
  `--platforms`: without it the target platform stays the macOS host, and
  `//...` leaves these targets out without failing, and only the summary of
  `bazel test` counts the tests among them as skipped. You need no `target_compatible_with` of your own. A workspace's
  target holds what the root depends on too, so a native package among the
  root's dependencies has every workspace skipped. One among a workspace's own
  has only that workspace, and those that reach it, skipped.
- The module is built for the Node.js toolchain's ABI, and loads only in a
  Node.js with that ABI.
- The Makefiles node-gyp writes run the host's shell and coreutils (`sh`,
  `sed`, `rm`, `mv`, `cp`, `ln`, `mkdir`, `touch`) from `/usr/bin` and `/bin`,
  so a gyp action that names `python` or `cc` itself, rather than the
  variables node-gyp sets, would find the host's there too.
- Tested with the `llvm` toolchain, whose `lld` links the toolchain's static
  C++ runtime wherever it appears on the command line. gyp puts the
  runtime, which the build passes in `LDFLAGS`, before the module's objects,
  so with a toolchain that supplies a static C++ runtime and a linker that
  resolves archives in order (GNU `ld`, `gold`), we expect the runtime to be
  left unlinked and the module to fail to load; no such toolchain has been
  run. A toolchain that supplies no static C++ runtime passes none.
- Two named packages that depend on each other, directly or through other
  packages, form a cycle of actions, which Bazel refuses.

#### Another make, or a platform with musl

`rules_yarn` pins [conda-forge's build](https://github.com/conda-forge/make-feedstock)
of GNU make 4.4.1 for Linux on x86_64 and aarch64, and downloads it only for an
install that names a package for building. It needs glibc. To use another make,
register a toolchain of your own. Bazel takes one the root module registers
before the ruleset's:

```starlark
load("@parkrevil_rules_yarn//yarn:defs.bzl", "yarn_native_build_toolchain")

yarn_native_build_toolchain(
    name = "native_build",
    arch = "x64",
    # A program that runs on the execution platform: a file, or a target that
    # builds one, such as the one below.
    make = "@make//:make",
)

toolchain(
    name = "native_build_toolchain",
    exec_compatible_with = [
        "@parkrevil_rules_yarn//yarn/native:glibc",
        "@platforms//cpu:x86_64",
        "@platforms//os:linux",
    ],
    target_compatible_with = [
        "@parkrevil_rules_yarn//yarn/native:glibc",
        "@platforms//cpu:x86_64",
        "@platforms//os:linux",
    ],
    toolchain = ":native_build",
    toolchain_type = "@parkrevil_rules_yarn//yarn/native:toolchain_type",
)
```

```starlark
# MODULE.bazel. This module builds GNU make from source, with the C/C++
# toolchain you register.
bazel_dep(name = "make", version = "4.4.1.bcr.3")
register_toolchains("//:native_build_toolchain")
```

Bazel has no constraint for a C library, so a platform with musl, such as one of
Alpine Linux, must say so, both as the target and as the execution platform. For a
toolchain of such a platform, put `:musl` in both lists above, or Bazel never takes it:

```starlark
platform(
    name = "alpine",
    constraint_values = [
        "@parkrevil_rules_yarn//yarn/native:musl",
        "@platforms//cpu:x86_64",
        "@platforms//os:linux",
    ],
)
```

It then never gets the pinned make: without a toolchain of yours, a target that
holds a package named for building fails, saying that no registered platform can
build it. A platform that names no C library this way counts as one with glibc,
even if it names one with a constraint of another module's. What needs a built
package then fails only when the build runs, for want of a Node.js or a pinned make
that starts, and the error names musl as the likely cause and the constraint to give.
Where a make of your own does not run, the error names it and says that it is your
toolchain's.

The constraint is about make alone. No native module has been built on musl with
these rules; only the choice of toolchain is tested. Such a platform also needs:

- A Node.js toolchain that runs there. The Node.js that `rules_nodejs` downloads needs
  glibc, and every action of an install runs Node.js. Without one, where every
  execution platform has musl, the first action to run fails, which unpacks a package,
  with the system's own message (`not found`, or one that names a loader).
- A Python toolchain that runs there. `rules_python` takes its builds for glibc unless
  `--@rules_python//python/config_settings:py_linux_libc=musl` is set, and 1.9.0 has
  builds for musl on x86_64 alone.
- A C/C++ toolchain that targets musl, also for a make built from source as above.
  Some have a constraint of their own for that, such as `llvm`'s
  `@llvm//constraints/libc:musl`, and take a platform without it for one with glibc.

The build runs the toolchain's make, and puts it ahead of the host's on `PATH`. A
package can still get the host's by another name, such as `gmake`, by its path, or
with a `PATH` of its own.

### Offline production archives

`yarn_production_archive` gives a workspace's dependencies as one
`.tar.gz`, laid out by Yarn's `node-modules` linker for the platform it is
built for: what an image layer or a deployment unpacks beside the workspaces'
own files.

```starlark
# MODULE.bazel
yarn.install(
    name = "npm",
    production_cache = True,
    supported_architectures = {"os": ["linux", "darwin"], "cpu": ["x64", "arm64"], "libc": ["glibc"]},
    ...
)

# BUILD.bazel
yarn_production_archive(
    name = "dependencies",
    install = "@npm//:production_inputs",
    libc = select({"@platforms//os:linux": "glibc", "//conditions:default": ""}),
    workspaces = ["backend"],
)
```

The action runs `yarn workspaces focus` with the install's Yarn on the project's
manifests and lockfile and the files of Yarn's cache for the packages it needs,
without network or lifecycle scripts. The action that extracts a package for the
installed tree also makes that file, so where the tree is built for the same
platform and configuration, the archive makes no package again. Elsewhere it
extracts each package it takes. The archive holds the root's and each workspace's
`node_modules`, with Yarn's links and execute bits. A link to a workspace leads
to where its directory is in the project; place the workspace's files there. No
file of a workspace but its manifest is an input, so an edit of a source builds
no archive.

The action lays the dependencies out in its temporary directory, `TMPDIR` or
`/tmp`, which needs room for all of them and for a copy of the packages Yarn
takes them from, and writes nothing beside the archive. The copy is so that each
package is read once from the action's inputs, which a remote worker may fetch
each time they are read; Yarn reads each two or three times. The action reads
eight at a time. Where a remote worker counts that directory's files against a
limit, a large archive needs a worker whose temporary directory is outside it,
or a higher one.

`production_cache = True` has two costs, whether or not an archive is built:

- Building the installed tree also downloads the tarballs that only an archive
  takes: the original of each patched package, and each package for none of
  `supported_architectures` that an archive may need all the same, as one that a
  development dependency hides (below).
- The file made for Yarn's cache is kept beside each extracted package, in the
  remote cache too if there is one: about 1.7 GB for a project of 3,000 packages.

The operating system and CPU are those of the target platform, so a transition
or `--platforms` gives each platform its own archive. Any system and CPU whose
name Node.js documents will do; for another, the analysis fails. An archive for
Windows has the packages for it, but links in `node_modules/.bin` as on Linux:
Yarn writes the `.cmd` files Windows needs only when it runs there. No constraint of
`@platforms` says which libc a Linux platform has, so `libc` must. The install's
`supported_architectures` must include the platform. The action takes the
packages that the archive's workspaces need on its platform alone, those of
development dependencies only with `production = False`, and what Yarn reads
whatever the archive is: the original of each package a `patch:` entry changes,
each package of another platform that a workspace in the archive reaches without
passing an optional dependency, even one that is optional everywhere else, and
what `packageExtensions` gives any workspace, though it lays out none of them
unless the archive needs it. For a workspace whose `package.json` `manifests`
replaces, its optional dependencies count as not optional here, since the given
file may leave out the entry that makes them so.

The archive fails to build when `yarn.lock` does not record what the project
asks for, or not as Yarn resolves it. That includes, without development
dependencies, a workspace whose dependency and dev dependency give one package
different ranges. It fails when a cached package is not the one its lockfile
checksum names, and when a project plugin makes a request the pin file does not
record. It fails when it needs a hidden package (below) that is for none of
`supported_architectures` and that a `patch:` entry changes, if the patch does
not apply, naming the package and giving Yarn's reason. The install, which needs
no such package, succeeds; any other error as it makes the package's file, such as
a full disk or a patch file Yarn cannot read, fails the install.

A development dependency hides a dependency of the same name from the install,
which so never resolves that one. Where Yarn refuses it (its `catalog:` has no
such entry, or no resolver takes its range), or a project plugin fails with the
install's refusal of a request, the install succeeds, and an archive that needs
the dependency fails when Bazel analyses it, naming the dependency, its
`package.json` and the reason. One whose `manifests` replace that
`package.json`, or that of a workspace the archive reaches it through, is left
for Yarn to refuse as the archive is made, since the given file may leave the
dependency out. A plugin that fails in any other way fails the install, and so
does a package that Yarn's cache should have a file for and has none.

An install with `production_cache` refuses a `.yarnrc.yml` that sets
`nmHoistingLimits`, `nmSelfReferences` or `nmMode`.

`yarn.lock` has no checksum for a package that only some platforms use. What
holds those is the integrity Bazel checks each tarball against as it downloads
it, from the pin file. The action checks the others against `yarn.lock` before
Yarn starts.

`manifests` gives a manifest to use in place of a workspace's, to leave
dependencies out of the archive. Any other difference from the project's own
manifest, in a field [an install reads](#what-installs-again) or one
`manifest_fields` names, fails the build. So does one in any field where the
install reads the workspace's `package.json` whole: the project's plugins may
read it.

An archive or a [production closure](#production-closures)? Both are what
`yarn workspaces focus --production` lays out.

- An archive is one file, made when it is built. It takes several platforms,
  each workspace set, development dependencies (`production = False`) and
  manifests of your own without fetching the install again. Building one for a
  changed dependency writes the whole of it again.
- A closure is data over the install's package artifacts, for a rule that places
  each package itself, such as one image layer per package. Changing
  `production` runs the install again.

Neither holds a package that `build` compiles as it was compiled: a closure
refuses one, and an archive has it as it was published, unbuilt.

Every configuration's action for one platform is the same but for the paths of
its files. With Bazel's `--experimental_output_paths=strip`, which Bazel marks
experimental, and a sandboxed or remote strategy, the paths are the same too,
so what `-c opt` builds is found in the cache for a `fastbuild` build. So are the
packages extracted for either. The rules do not need the flag.

### Production closures

`production` names workspaces, by directory (`.` for the root), to give a
production closure: exactly what `yarn workspaces focus <workspace>
--production` installs with Yarn's `node-modules` linker, the packages an
image of that workspace needs, as the install's own package artifacts and at
the paths Yarn puts them.

```starlark
yarn.install(
    name = "npm",
    production = ["packages/backend"],
    supported_architectures = {"os": ["linux"], "cpu": ["x64"], "libc": ["glibc"]},
    ...
)
```

Yarn itself selects the closure: after the install, the selected Yarn runs
that focus on a fresh copy of the project's manifests, lockfile and patches,
with the install's settings, cache and loopback registry, lifecycle scripts
disabled and the `node-modules` linker, whatever the project uses locally.
Each entry then gives a target, `:packages/backend/production`
(`:production` for the root), carrying `YarnProductionInfo` from
`@parkrevil_rules_yarn//yarn:providers.bzl`:

- `packages`: one struct per location Yarn installs a package at, sorted by
  path: `path` (under the project root, `node_modules/…`, nested where Yarn
  nests it), `label`, `name`, `version`, `locator`, `files` (the install's
  directory artifact of the package) and `executables` (the files, relative
  to `path`, whose owner execute bit Yarn's tree sets there, such as the
  targets of `.bin` entries, which Yarn makes executable).
- `links`: each link Yarn writes, by its path under the project root, to its
  relative target as Yarn wrote it: to workspaces, to `link:` directories,
  and `.bin` entries.
- `directories`: the workspaces and `link:` directories those links point at,
  whose files the target does not carry: the consumer places them.
- `architectures`, `yarn_version` and `node_version`, as in
  `YarnNodeModulesInfo`.

Each package the closures hold also has a target of its own,
`:store/<name>@<version>-<hash>`, the hash taken from its locator without
Yarn's virtual part, so that it does not move when unrelated dependencies
change the install; several locations of one package share it. Building a
production target builds those packages and nothing else.

The same data is in `production.bzl` at the repository's root, for a macro
that needs it while BUILD files load, such as one writing an image layer's
`srcs` and `symlinks`:

```starlark
load("@npm//:production.bzl", "PRODUCTION")

backend = PRODUCTION["packages/backend"]
srcs = {"/app/" + p.path: p.label for p in backend.packages}
symlinks = {"/app/" + path: target for path, target in backend.links.items()}
```

Its labels are written `Label("//:store/…")`, which names this repository
whatever the consumer calls it, and its bytes do not depend on the output
base. It is always there: `PRODUCTION = {}` without `production`.

A production target is for the platforms the install names, which it must, and
builds whatever the target platform, so that a tree for Linux can go into an image
made on a Mac. Its `architectures` say what it is for.

The modes are data, not artifact bits: Bazel gives every file of an
installed package mode 555, so a consumer that wants Yarn's tree applies
`executables` (and 644 to every other file) as it places the packages.

Fetching fails, naming the cause, when an entry is not a workspace, the
workspace has no `name`, or an entry is given twice; when
`supported_architectures` does not name each of `os`, `cpu` and `libc`,
since Yarn takes a missing one as the host's (name `current` to take the
host's, which then makes the closure the host's); when a package named in
`build` is in the closure; when
`.yarnrc.yml` sets `nmHoistingLimits`, `nmSelfReferences` or `nmMode`, or a
manifest sets `installConfig`; when a workspace in the closure declares
`bin`; when the focus asks the registry for anything the install did not
fetch; when a package's files in Yarn's tree differ from the install's
artifact of it other than by a `.bin` target's execute bit; and when Yarn's
tree holds a file in a `node_modules`, scope or `.bin` directory other than
its records in the root's `node_modules` (`.yarn-state.yml`,
`.package-map.json`).

Known limits:

- The production tree is hoisted only, whatever the project's linker.
- A project that sets any `node-modules` linker setting cannot have a
  production target, and no workspace's dependencies can be excluded.
- A dependency whose range a dev dependency of the same workspace overrides
  in `yarn.lock` (`dependencies: {"x": "^1.0.0"}`, `devDependencies: {"x":
  "2.0.0"}`) cannot have one: a production focus drops `devDependencies` and
  resolves the range afresh, which the loopback registry refuses. Give both
  the same range.
- A package that ships files in its own root `node_modules` directory cannot
  be in a closure: Yarn's `node-modules` linker empties that directory, so
  the install's artifact is not what Yarn lays out there.
- Changing `production` runs the whole install again, without downloading.
- A production target holds every architecture the install names.
- A package named in `build` cannot be in a closure: its built files would
  be checked against no Yarn run.
- A package at several locations is one artifact placed at each.

### Hoisted layout

`hoisted = True` gives `:hoisted`: the whole project's layout as `yarn
install` writes it with Yarn's `node-modules` linker, dev dependencies
included, for actions that need a hoisted `node_modules` (a bundler that
loads packages its manifests do not declare, or that would bundle the pnpm
layout's per-peer-set copies twice). It is data over the install's own
package artifacts, one directory artifact per package, which the consumer
places at Yarn's paths; nothing copies a package, and no one action's
outputs hold the whole project, which on a large project would exceed a
remote executor's limit on the files one action may write.

```starlark
yarn.install(
    name = "npm",
    hoisted = True,
    supported_architectures = {"os": ["linux"], "cpu": ["x64"], "libc": ["glibc"]},
    ...
)
```

Yarn itself lays the project out: after the install, the selected Yarn runs
`yarn install --immutable --mode=skip-build` on a fresh copy of the
project's manifests, lockfile and patches, with the install's settings,
cache and loopback registry, lifecycle scripts disabled and the
`node-modules` linker, whatever the project uses locally. Each package
location Yarn writes is then matched to the install's own artifact of that
package, byte for byte: the store target `:store/<name>@<version>-<hash>`
that production closures use too, so a lockfile change leaves every other
package's artifact as it was, and only the changed packages are extracted
again.

`:hoisted` carries `YarnHoistedInfo` from
`@parkrevil_rules_yarn//yarn:providers.bzl`:

- `packages`: a dict from each location Yarn installs a package at, by its
  path under the project root (`node_modules/foo`, `node_modules/@s/bar`,
  `packages/backend/node_modules/baz`, `node_modules/a/node_modules/b`), to
  the package's directory artifact, a `File`. Several locations of one
  package share one artifact.
- `bins`: each `.bin` entry Yarn writes that leads into a package location,
  by its path under the project root, to its relative target as Yarn wrote
  it. These are the only links Yarn writes among package locations.
- `links`: each link Yarn writes into a workspace or a `link:` directory
  (the root's links to its workspaces, a workspace's `link:` dependency, a
  `.bin` entry leading into one), by its path under the project root, to its
  relative target as Yarn wrote it.
- `directories`: the workspaces and `link:` directories `links` lead into,
  whose files the consumer places.
- `files`: a depset of the package artifacts, each once, for an action's
  inputs; `DefaultInfo` holds the same.
- `executables`: the files Yarn's tree has executable, by path under the
  project root. `made_executable`: those of them the install's package
  directory does not have executable, the `.bin` targets Yarn makes
  executable. A package artifact keeps its extraction's modes where the
  executor that produced it reports them, so a `.bin` target is executable
  in it only where Bazel made it so (every file of an artifact Bazel
  produced locally is 555); a consumer that runs one runs it through `node`
  or applies the bit in its own copy.
- `listing`: a file, also in the `listing` output group, written when the
  repository is fetched (below).
- `architectures`, `yarn_version` and `node_version`, as in
  `YarnNodeModulesInfo`.

To stage it, an action takes `files` as inputs and, where it runs, creates
under its copy of the project:

1. each location of `packages`, each before the locations nested in it (as
   byte order of path gives), as a symbolic link to its artifact; a location that others lie inside (`node_modules/a` with
   `node_modules/a/node_modules/b`) as a directory holding one link per
   entry of its artifact, so that the nested ones can be placed in it
   (fetching refuses a package that ships files in its own root
   `node_modules`, so nothing there is the package's);
2. each of `bins` and `links` as a symbolic link with the target given;
3. every workspace and `link:` directory it uses, from its own sources.
   `directories` lists only those some link leads into; a workspace no link
   leads into, such as the root or one nothing depends on, is the
   consumer's to stage all the same.

Node.js must then resolve through the links rather than to the artifacts'
real paths, where a package's dependencies are not: run it with
`--preserve-symlinks --preserve-symlinks-main`. Under
`--preserve-symlinks-main` the main module keeps the path it is given, so a
`.bin` entry whose program requires a file beside it is run as
`node --preserve-symlinks --preserve-symlinks-main <the entry's target>`, the
entry's path joined with its target, not by the entry's own path.

The listing is how two hosts' layouts are compared: run
`bazel build @npm//:hoisted --output_groups=listing` on each and compare the
files. Each line is the JSON text of an array of strings, as JavaScript's
`JSON.stringify` writes it (no whitespace; `"`, `\` and every character
below U+0020 escaped, as `\"`, `\\`, `\b`, `\t`, `\n`, `\f`, `\r` or
`\u00xx` in lower-case hex; every other character as itself), then a
newline, the whole file UTF-8. So no path or link target can end a line or
be read as another field. The lines, kinds in this order, and within a kind
in the order of the UTF-8 bytes of the path:

- `["p", <path>, <store target>, <digest>]` per location of `packages`;
- `["b", <path>, <target>]` per bin, `["l", <path>, <target>]` per link,
  `["d", <path>]` per directory;
- `["x", <path>]` per file of `executables`, `["m", <path>]` per file of
  `made_executable`.

A location's digest is the lower-case hex SHA-256 of the UTF-8 bytes of one
line per entry of the package directory, by the same encoding, in the order
of a depth-first walk: each directory's names sorted by their UTF-8 bytes,
and a directory's line followed at once by the lines of what it holds.
An entry's line is `["d", <path>]` for a directory, `["f", <sha256>,
<path>]` for a file, with the lower-case hex SHA-256 of its bytes, and
`["l", <path>, <target>]` for a symbolic link, not followed, with its
target as stored; `<path>` is relative to the package directory, its names
joined by `/`. Modes are not in it, since an artifact's modes depend on
where it was extracted; the `x` and `m` lines give the execute bits, Yarn's
and, with `m`, the package directory's (every file not on an `m` line has
the same bit in both). The store target is named by the package's
devirtualized locator, so the listing names nothing of the host.

The listing describes the store directories the install compared with
Yarn's tree when it fetched the repository, not the artifacts Bazel
extracts from the same archives in actions. Equal listings on two hosts
mean the two fetches gave the same layout of the same package contents; they
do not by themselves show that the artifacts extracted on a remote executor
hold the same bytes. That the artifacts match the listing is tested on one
host only (the integration test computes each artifact's digest).

Without `hoisted`, the install is unchanged: no other Yarn run, no other
target and no listing.

Fetching fails, naming the cause, before any Yarn run, when `build` is
given: the layout is the install's unbuilt package artifacts, and a build's
files would be checked against no Yarn run; when `supported_architectures`
does not name exactly one `os`, one `cpu` and one `libc`, none of them
`current`: the layout is for one platform, and must not depend on the host
that fetches it; when `.yarnrc.yml` sets `nmHoistingLimits`,
`nmSelfReferences` or `nmMode`, or a manifest sets `installConfig`; and when
a workspace declares `bin`, which Yarn links only when the bin's file exists,
and it does not in the copy of the manifests Yarn runs on. After Yarn's run,
it fails when Yarn asks the registry for anything the install did not
fetch; when a package's files in Yarn's tree differ from the install's
artifact other than by a `.bin` target's execute bit, as for a package
shipping files in its own root `node_modules`, which the linker empties;
when Yarn's tree holds a file in a `node_modules`, scope or `.bin` directory
other than its two records; and when Yarn writes a link into a package
location that is not a `.bin` entry.

Known limits:

- The layout is for one named platform, and `libc` must be named, so a
  layout for macOS, where no libc applies, cannot be given.
- A project that sets any `node-modules` linker setting, whose workspaces
  declare `bin`, or that names packages in `build`, cannot have a hoisted
  layout.
- Yarn's records (`node_modules/.yarn-state.yml`,
  `node_modules/.package-map.json`) are not in the layout.
- Node.js resolves the staged layout only with `--preserve-symlinks`, and a
  `.bin` entry's program only when run by its target.
- Changing `hoisted` runs the whole install again, without downloading.

## Running package scripts

`yarn_run` runs one of a workspace's `package.json` scripts as an action, and
`yarn_run_test` as a test, over the workspace's target from `yarn.install`,
which needs `sources`:

```starlark
# packages/app/BUILD.bazel
load("@parkrevil_rules_yarn//yarn:defs.bzl", "yarn_run", "yarn_run_test")

# This workspace's files, for the root's `sources`: a glob in the root's
# package does not cross into this one.
filegroup(
    name = "files",
    srcs = glob(["**"], exclude = ["BUILD.bazel"]),
    visibility = ["//:__pkg__"],
)

yarn_run(
    name = "build",
    out_dirs = ["dist"],
    script = "build",
    workspace = "@npm//:packages/app/workspace",
)

yarn_run_test(
    name = "test",
    script = "test",
    workspace = "@npm//:packages/app/workspace",
)
```

The rule must be in the workspace's own package (the root's for
`@npm//:workspace`), so a declared output is at its path in the project:
`out_dirs = ["dist"]` above is the project's `packages/app/dist`. The root's
`sources` then lists `//packages/app:files` beside its own glob.

An input whose Bazel path is not the path the script expects goes in `placed`,
a map from a target to a path relative to the project:

```starlark
yarn_run_test(
    name = "server_test",
    placed = {
        # What a bundler's rule built for another workspace, in a directory
        # it named, where that workspace's package.json says its build is.
        "//packages/lib:bundle": "packages/lib/dist",
        # The directory a rule of another package declares, at a path the
        # checkout does not have. A source directory serves as well.
        "//tools/site": "embedded/site",
    },
    script = "test",
    workspace = "@npm//:packages/app/workspace",
)
```

Each target gives one file or one directory (a tree artifact, as each of
`out_dirs` is, or a source directory); a `filegroup` of a directory's files is
refused. A path that leaves the project, is under `node_modules` or `.yarn`,
names `yarn.lock`, or overlaps another file of the run or an output is refused
at analysis; in a test, so are two inputs that overlap in its runfiles, as one
file built in two configurations does, unless both are source files. Names
that differ only in the case of ASCII letters are one name to these checks, on
every host. Two that differ otherwise and that a file system takes for one
(`K` and the Kelvin sign on macOS) are refused when the script runs, except in
a test's runfiles, which the rule cannot see. Checked-out files at their own
paths, and workspaces, may differ in case alone, as the checkout shows the
disk allows. What a
directory holds shows only when the script runs: a `yarn.lock` in it is
refused then, and a `package.json` at a path the root's `workspaces` globs
match is a workspace `yarn.lock` does not have, which Yarn refuses.

What a run does:

- **Through Yarn.** It runs the script as `yarn run <script> <args>` runs
  it, with the Yarn the install selected, on the Bazel-managed Node.js, so
  the script gets Yarn's shell, its environment (`npm_package_name`,
  `npm_lifecycle_event`, `INIT_CWD`, `PROJECT_CWD`), its dependencies'
  binaries on `PATH`, and `yarn` itself, which sees the same project. The
  command is the run plugin's `yarn rules-yarn-run <workspace> <script>
  <args>`, which resolves the project from the lockfile and calls Yarn's
  own `scriptUtils.executeWorkspaceScript`, as `yarn run` does.
- **In a project root of its own,** in the action's scratch space, or under
  `TEST_TMPDIR` for a test, whose every project path is real: the
  `package.json` of every workspace and the project's `yarn.lock`; writable
  copies of the files of every workspace the
  run's workspace reaches (its own, the root, those enclosing it or
  declaring it in their `workspaces`, and those it links or depends on
  through others); Yarn's links between them, as Yarn wrote them; and each
  `node_modules` a real directory, whose only link out of the project is
  `node_modules/.store`, to the installed packages. `srcs` (`data` for a
  test) adds inputs at their paths in the project, and `placed` at paths you
  choose.
- **Over the installed tree, with no install state.** Yarn asks a linker
  where each installed package is. The run's plugin, which the home
  folder's `.yarnrc.yml` lists, registers a linker of `rules_yarn`'s own,
  selected by `nodeLinker: rules-yarn-tree`, that reads the `node_modules`
  tree the install laid out: a workspace is at its directory, and any other
  package at the target of the tree's link to it beside a
  package that depends on it, looked for there only, so each package gets
  the copy Yarn's own `pnpm` linker gives it, also where the run's tree
  leaves out the links of workspaces it does not reach. A package Yarn asks
  for that the tree does not hold fails the run, naming it. Nothing of
  Yarn's private state is carried or relocated. A `yarn` a script runs
  loads the same plugin; it writes the install state it makes to scratch
  space outside the project root, and refuses to install, before resolving
  anything. A workspace with peers, which Yarn instantiates once
  per dependent, is at its own directory, so a dependent can run its
  binaries; with Yarn's own `pnpm` linker it is at a path in Yarn's virtual
  filesystem that a binary's wrapper cannot open.
- **In an environment built from nothing:** Yarn's settings as `YARN_*`
  variables, the network off in Yarn, no global cache, home, temporary, cache,
  global and `XDG_*` folders in scratch space, `TZ=UTC`, `LANG=C.UTF-8` and
  `CI=true` (`ci = False` leaves `CI` unset). Yarn reads no configuration
  file but two in scratch space, outside the project root, to which the run
  adds nothing: the settings the install carries from `.yarnrc.yml`, one
  directory above the project under a name drawn afresh for each run, and a
  `.yarnrc.yml` in the run's home folder setting `injectEnvironmentFiles` to
  `[]`, so no `.env.yarn` file is read, and listing the run's plugin. A
  test's script also has, when Bazel sets them, the variables of Bazel's test protocol (the Test
  Encyclopedia's "Initial conditions", the same at Bazel 8.3.0 and 9.2.0)
  that mean something in the project root: `XML_OUTPUT_FILE`,
  `TEST_UNDECLARED_OUTPUTS_DIR`, `TEST_UNDECLARED_OUTPUTS_ANNOTATIONS_DIR`,
  `TEST_WARNINGS_OUTPUT_FILE`, `TEST_INFRASTRUCTURE_FAILURE_FILE`,
  `TEST_LOGSPLITTER_OUTPUT_FILE`, `TEST_PREMATURE_EXIT_FILE`,
  `TEST_SHARD_INDEX`, `TEST_TOTAL_SHARDS`, `TEST_SHARD_STATUS_FILE`,
  `TESTBRIDGE_TEST_ONLY` (`--test_filter`), `TEST_RUN_NUMBER`,
  `TEST_RANDOM_SEED`, `TEST_TARGET`, `TEST_SIZE`, `TEST_TIMEOUT` and
  `BAZEL_TEST`. Not passed on: `TEST_SRCDIR`, `JAVA_RUNFILES`,
  `TEST_WORKSPACE`, `TEST_BINARY` and `TEST_UNUSED_RUNFILES_LOG_FILE` (the
  last two beyond the Encyclopedia, which Bazel 9.2.0 sets), which name the
  runfiles tree, where the script does not run; `TEST_TMPDIR`, which holds
  the run's scratch space, whose own temporary folder is `TMPDIR`; `HOME`,
  `PATH`, `TZ`, `LANG` and `PWD`, which the run or Yarn sets; and the
  host's `USER`, `LOGNAME`, `SHLVL`, `LD_LIBRARY_PATH`, `LANGUAGE` and
  `LC_*`. The integration test checks that every protocol variable Bazel
  sets in a test is one of these, passed on or not. `--test_env` variables are not passed on either:
  Bazel puts them in the test's environment as it does the host's, and the
  run cannot tell them apart; `env` is the way to add one. `env` adds
  variables, but not those the run, Yarn or the test protocol sets.
- **Outputs are copied out** after the script succeeds, files and directories
  alike, keeping their modes. A declared output the script did not write, or
  a symbolic link in one, fails the action.
- Actions and tests are tagged `block-network`.
- **One action for every configuration.** Under Bazel's
  `--experimental_output_paths=strip`, which Bazel marks experimental, and a
  sandboxed or remote strategy, an action's paths no longer hold the
  configuration's name, so what a `fastbuild` build ran is found in the cache
  for `-c opt` and for a tool, when its inputs are the same. `yarn_declarations`
  is the same. Neither needs the flag, and it changes nothing for a test.

Refused at analysis, naming what is wrong: a script the workspace's
`package.json` does not have, or a name Yarn would resolve elsewhere (a
binary, another workspace's script); a rule outside the workspace's package;
a declared output that leaves the workspace or enters a workspace nested in
it, that names `node_modules`, `package.json` or `yarn.lock`, or that
overlaps a copied source, an extra input or another output; an extra input
outside the project, under `node_modules` or `.yarn`, named `yarn.lock`, that
is the `package.json` of a workspace the run does not reach, on
a copied source or on another extra input (a `yarn.lock` inside an extra
directory fails the run, naming it: Yarn takes the nearest directory holding
a `yarn.lock` as the project root); and an `env` variable the run, Yarn or
the test protocol sets: `BERRY_BIN_FOLDER`, `CI`, `HOME`, `INIT_CWD`,
`LANG`, `NODE_OPTIONS`, `PROJECT_CWD`, `PWD` (Yarn sets it for every
command), `SHLVL` (the host's `/bin/sh` sets it running Yarn's `node` and
`yarn` shims), `TMPDIR`, `TZ`, `BAZEL_TEST`, `JAVA_RUNFILES`,
`TESTBRIDGE_TEST_ONLY`, `XML_OUTPUT_FILE` and every `TEST_*` variable
above, passed on or not, and every name starting `COREPACK_`,
`XDG_` or `npm_` (Yarn's `npm_package_*`, `npm_lifecycle_event`,
`npm_execpath`, `npm_node_execpath` and `npm_config_user_agent`), as
written, so `NPM_TOKEN` is allowed; and `PATH` and every name starting
`YARN_`, in any case, as Yarn reads them.

What it does not isolate, and known limits:

- `PATH` holds the host's `/usr/bin` and `/bin` after Node.js's directory,
  which a script's shell commands use; on Windows, `System32` and the directory
  it is in.
- On Windows the run also sets `APPDATA`, `ComSpec`, `LOCALAPPDATA`, `PATHEXT`,
  `SystemRoot`, `TEMP`, `TMP`, `USERPROFILE` and `windir`, in any case, and fails
  there if `env` sets one, or sets one of the names above in another case, such as
  `node_options` or `ci`; of those starting `npm_`, only the ones Yarn sets, so
  `NPM_TOKEN` is allowed there too. Elsewhere they are the script's own.
- On Windows a path in `placed`, an extra input or an output fails the run if it
  holds a `\` or a `:`, or a name ending in a dot or a space, which Windows takes
  for another path.
- The network is blocked only where Bazel's strategy can block it; elsewhere
  only Yarn's own network is off.
- Packages in the store are reached through a link to the installed tree; a
  package's own requires walk that tree, so outside a sandbox or remote
  execution they can reach store packages outside the run's closure that
  happen to be built.
- A script needing workspaces its own does not reach (a root `tsc` whose
  `include` names every package, `yarn workspaces foreach`) runs over the
  root's target, whose reach you widen by depending on those workspaces from
  the root. `yarn workspace <other> run` finds any workspace, or with
  `reached_workspaces_only` one the run reaches; it does not bring that
  workspace's files.
- Only the `pnpm` linker's layout is run, so a phantom dependency that a
  hoisted `node-modules` checkout resolves does not resolve here. The
  project's Yarn `plugins` are not loaded.
- A script that reads Yarn's configuration sees `nodeLinker` as
  `rules-yarn-tree`, the run's linker, not `pnpm`.
- What a script writes outside its declared outputs is lost.
- The scratch directory's absolute path differs on every run, and the script
  sees it as its working directory, `INIT_CWD`, `PROJECT_CWD`, `HOME` and
  `TMPDIR`; an output that embeds one of these (a source map's absolute
  path, a build tool's cache key) differs on every run too.

### Splitting a test into shards

Bazel's `shard_count` runs a test as several at once. `shard_args` tells the
script which part of the test each one is:

```starlark
yarn_run_test(
    name = "test",
    script = "test",
    shard_args = ["--shard={shard}/{total}"],
    shard_count = 4,
    workspace = "@npm//:packages/app/workspace",
)
```

`{shard}` is the shard, counted from 1, and `{total}` their number; both must be
there. The arguments follow the test's `args` and any `--test_arg`. The ones
above are Jest's. A run that Bazel does not shard, as under
`--test_sharding_strategy=disabled`, has none of them and runs the whole test. Bazel names the shard that failed,
`FAIL: //packages/app:test (shard 2 of 4)`, and keeps a log for each.

- **Shards can make a test finish sooner, never cheaper.** Each is a run of its own,
  which builds the project root and starts the runner again, and an edit runs
  all of them again. To run less after an edit, split the test into targets
  whose inputs differ.
- **Nothing checks that the script shards.** `shard_args` has the run tell Bazel
  that it does. A script that ignores the arguments runs the whole test in every
  shard, and passes. So does `"test": "jest && node report.js"`: Yarn appends the
  arguments to the script's last command, so `report.js` gets them and Jest does
  not. Name a script that runs the test runner alone.
- **Keep `shard_count` at or below the number of test files,** or give Jest
  `--passWithNoTests`: it fails a shard that has none. With that option a run
  that finds no test files at all passes too. What counts is the files the run
  selects: to run a few of them with `--test_arg`, add
  `--test_sharding_strategy=disabled`.
- **Jest's `coverageThreshold` is checked in each shard,** which covers only a
  part of the code, so a threshold the whole test meets can fail.
- `shard_count` without `shard_args` fails the test, unless the script creates
  the file `TEST_SHARD_STATUS_FILE` names.

### Running again only when something it reaches changes

A run has every workspace's `package.json` and the whole `yarn.lock`, so a
change to any of them runs it again. For a script that needs only its own
workspace and those it reaches, such as a workspace's tests, set
`reached_workspaces_only`:

```starlark
yarn_run_test(
    name = "test",
    reached_workspaces_only = True,
    script = "test",
    workspace = "@npm//:packages/app/workspace",
)
```

The run then has the `package.json` files of those workspaces alone, and a
`yarn.lock` with the entries they resolve to, written by Yarn's own code. So
editing another workspace's `package.json`, or changing the version of a
package only another depends on, does not run it again, but for the two
cases at the end of this section, of shared peers and of Bazel 8.3.0.

Yarn then knows no other workspace, and finds nothing wrong. A script that
checks the whole project would pass having checked a part of it, so the run
refuses Yarn's commands that look for workspaces through the whole project,
naming the attribute:

- `yarn constraints`, with `query` and `source`
- `yarn dedupe`
- `yarn explain peer-requirements`
- `yarn info` and `yarn npm audit` with `--all` (`-A`)
- `yarn version check`, and `yarn version` and `yarn version apply` with
  `--all`
- `yarn why`
- `yarn workspaces foreach` and `yarn workspaces list`

The run then fails, even if the script hides the refusal, as
`yarn workspaces list | wc -l` does. In a project the script makes for itself,
such as a test's fixture, they are not refused, unless it has the root
`package.json` or the `yarn.lock` of the run's, as a copy of the project does.

**Do not set it for a script or tool that finds the workspaces itself,** such
as one with a glob over `package.json` files, one that reads the root's
`workspaces` or `yarn.lock`, or one that uses `@yarnpkg/core`. Nothing refuses
those: they can pass having checked less. Nor is Yarn's command refused in a
copy of the project whose root `package.json` and `yarn.lock` both differ from
the run's, or when a tool starts Yarn with another `HOME`, where the run's
settings are not, and a refusal goes unseen if Yarn ran in the background and
outlives the script. And `yarn run a:b`, which looks for a script with a colon
in its name in every workspace, looks only in those the run has: it fails if
none has the script, and runs it if just one does, where in the whole project
several might.

A workspace whose directory holds another's, as the root's does, always has
every workspace, whatever the attribute says, since its scripts are where a
project keeps such checks. In no case does a run have the files or the
installed packages of a workspace its own does not reach.

What runs such a script again though nothing it loads changed:

- The root's `package.json`, and every other file of `sources` that belongs to
  the root, is an input of every run, so editing one runs them all again, as
  does a change to a setting the install carries from `.yarnrc.yml`,
  other than the limits `pnpmInstallConcurrency` and `taskPoolConcurrency`.
  Each run resolves its lockfile again inside Yarn.
- Yarn installs a package with peer dependencies once for all the workspaces
  that give it the same peers, in a directory named after one of them. A
  change to the dependencies of any workspace that uses the package, or
  adding one that does, can change which, and that runs the others' scripts
  again though nothing they load changed.
- On Bazel 8.3.0, every `yarn_run_test` runs again when any package's version
  changes: Bazel lists the install's packages in each test's runfiles. Bazel 9
  does not (`--incompatible_compact_repo_mapping_manifest`, its default), and
  `yarn_run` actions have no runfiles.

## Compiling TypeScript declarations

`yarn_declarations` type-checks one workspace with the TypeScript it resolves
and gives its declarations as a directory. Workspaces it depends on take part
through their own declarations, so an edit that leaves a workspace's
declarations as they were — a function's body, a test — recompiles no
dependent:

```starlark
# packages/app/BUILD.bazel
load("@parkrevil_rules_yarn//yarn:defs.bzl", "yarn_declarations")

TESTS = glob(["src/**/*.test.ts"])

yarn_declarations(
    name = "declarations",
    srcs = glob(["src/**"], exclude = TESTS),
    data = ["//:tsconfig.base.json"],  # what tsconfig.json extends
    test_srcs = TESTS,
    tsconfig = "//:tsconfig.json",
    visibility = ["//visibility:public"],
    workspace = "@npm//:packages/app/workspace",
    deps = ["//packages/lib:declarations"],
)
```

- **Resolution.** Imports resolve by package name through the links Yarn wrote.
  A dependency's `package.json` may name TypeScript sources in `main`, `types`,
  `typesVersions`, `exports` and `imports`; a dependent sees each such entry as
  the declaration of that source. An import of a workspace missing from `deps`
  fails. Dependencies' sources are not inputs; a `paths` entry that
  names one finds its declaration. Of a `package.json`, only what TypeScript
  resolves by is an input, unless the file is in `srcs` or `data`: list it when
  a source imports it, and then every edit of it compiles again.
- **What is compiled** is `srcs`, `test_srcs` and `globals`, whatever the
  tsconfig includes or excludes, with the `typescript` the workspace declares,
  or else the root's. Tests may be outside `root_dir`, and need not be what a
  declaration can describe; one that is not costs a second compilation. The
  rule sets where and what TypeScript emits and turns off `incremental`,
  `composite`, `declarationMap` and `preserveSymlinks`, since the install is
  links; every other option but `skipLibCheck` is the tsconfig's.
- **What is checked.** Under `skipLibCheck` TypeScript takes a type it cannot
  find for `any` and says nothing. So the declarations a workspace writes by hand
  and those its dependencies give are checked all the same, and a dependency
  whose declarations need a module, a global or a `lib` that this workspace does
  not have fails the build, naming the declaration. So does one that does not
  hold under this workspace's options, as may be where the two differ in
  `exactOptionalPropertyTypes` or `esModuleInterop`: give both the same.
  - The declarations TypeScript writes for a workspace are checked where each
    dependent compiles against them, not as they are written. Those of a
    workspace that no other depends on are never checked, so one may name a type
    that nothing resolves.
  - A dependency's declarations that name a package without types need a
    `declare module` for it in this workspace's `globals`, strict or not. For a
    workspace without `noImplicitAny`, this alone rests on the wording of
    TypeScript's `--traceResolution`: with a TypeScript that words it otherwise
    than those tested, such a type may be `any`.
  - `skipLibCheck` still passes over npm packages' declarations, `globals`,
    `data` and `test_srcs`. Checking them to do so adds about 2 s to a
    compilation that reaches 1,300 of their files, or 0.2 s with TypeScript 7.
- **What is given** is each source's declaration at its path in the workspace,
  and the hand-written declarations and JSON of `srcs`; JSON that dependents
  need not see belongs in `data`. A workspace whose `package.json` names
  `dist/index.d.ts` sets `root_dir = "src"` and `out_dir = "dist"`: what is
  under `src` is then given under `dist`, and the paths declarations and
  `package.json` name it by are changed to match. The output is the same on
  every machine: a declaration that would hold a path of the build, or refer
  to a file a dependent does not get, fails it, as does a `node_modules`
  directory above the one the build runs in.
- **Globals.** A global that one workspace's hand-written declaration declares
  is not seen by its dependents, as with a published package. Each that needs
  it, if only through a dependency's declarations, names the file in `globals`.
- **Tests that import a dependent.** When a workspace's tests use a workspace
  that depends on it, `deps` would be a cycle. Give the tests a target of their
  own, with the same `srcs`, the tests as `test_srcs`, and that workspace in
  `deps`; it takes `root_dir` and `out_dir` from the first target.

Tested with TypeScript 4.9.5, 5.6.3, 5.9.3, 6.0.3 and 7.1.2, in each module mode
a version has.

To put the declarations where another tool expects them, give the target to
`placed` of `yarn_run`: `{"//packages/app:declarations":
"dist-types/packages/app"}`.

## Public API

Each release attaches the API reference Bazel's `starlark_doc_extract`
extracts from `yarn/defs.bzl`, `yarn/extensions.bzl` and `yarn/providers.bzl`,
as `rules_yarn-<tag>.docs.tar.gz`, which the module's registry entry links as
`docs_url` for registry.bazel.build to render. A test requires every rule,
extension, tag, provider, attribute and field there to be documented.

### `yarn.distribution` (module extension tag)

| Attribute | Default | Description |
| --- | --- | --- |
| `version` | required | Exact Yarn version. It must be a version that `rules_yarn` records a digest for: currently `4.18.0`. |
| `name` | `yarn` | Name of the generated repository. Its `yarn` target is the Yarn entry point, so `@yarn` refers to it under the default name. |

The extension downloads the standalone Yarn bundle from `repo.yarnpkg.com`, the
same source [Corepack](https://github.com/nodejs/corepack) uses for Yarn 2 and
later, and checks it against the digest recorded in
[`yarn/private/versions.bzl`](yarn/private/versions.bzl). For an install it also
downloads, from `registry.npmjs.org` and by a digest recorded there, the version
of `@yarnpkg/core` that Yarn is built from, for the program with which Yarn
makes a package's files; `--downloader_config` can point it at a mirror.

Repository naming and version selection follow Bazel's
[module extension guidance](https://bazel.build/external/extension#best-practices):

- Only the root module may choose a repository name other than `yarn`.
- For each repository name, the module closest to the root module decides the
  version, so the root module's choice wins over its dependencies'.
- Declaring one repository name with two versions in that module is an error, as
  is requesting a version without a recorded digest.

### `yarn.install` (module extension tag)

| Attribute | Default | Description |
| --- | --- | --- |
| `name` | required | Name of the repository holding the installed packages. Only the root module may declare installs. |
| `package_json` | required | The project's root `package.json`. Yarn discovers the workspaces from it; see [Workspaces](#workspaces). |
| `lockfile` | `yarn.lock` beside `package_json` | The project's `yarn.lock`. |
| `pins` | `yarn_pins.json` beside `package_json` | The pin file `bazel run @<name>_pin//:pin` writes: every registry tarball, and for project plugins what each `spec` serves and the requests they make, each fetched only when the install uses it. It need not exist, or may be empty, before the first pin. |
| `yarnrc` | `.yarnrc.yml` beside `package_json`, if there is one | The project's `.yarnrc.yml`. Only the settings listed above are read from it. |
| `local_plugins` | `False` | Whether to load the project's Yarn plugins whose files are in the project; see [Project plugins](#project-plugins). |
| `external_plugins` | `False` | Whether to load the project's Yarn plugins Yarn would download, from the files the pin file pins for their URLs; see [Project plugins](#project-plugins). |
| `plugin_inputs` | `[]` | Source files of the project its Yarn plugins read, each named by its own label (a directory, a `filegroup` or a file outside the project is refused), staged at their paths in the install's copy of the project and in the pin target's. |
| `project_manifests` | `False` | Whether an install that loads the project's Yarn plugins reads only the fields of each `package.json` it needs itself and those in `manifest_fields`. One that loads none always does; see [What installs again](#what-installs-again). |
| `manifest_fields` | `[]` | With `project_manifests = True`, which it needs, further fields of each `package.json` to keep, for the project's Yarn plugins that read them. |
| `sources` | none | A target holding the project's own files, typically a `filegroup` globbing the project. It must be `//visibility:public`, since the install repository's name is not stable. Needed for the workspace targets. |
| `supported_architectures` | host | Yarn's `supportedArchitectures`: lists under `os`, `cpu` and `libc`. A target fails when it holds a package left out by these that its target platform would use. |
| `build` | `[]` | Packages whose native module node-gyp builds, on Linux; see [Native modules](#native-modules). |
| `production` | `[]` | Workspace directories (`.` for the root) to give a production closure, which requires `supported_architectures` to name `os`, `cpu` and `libc`; see [Production closures](#production-closures). |
| `production_cache` | `False` | Whether to give `:production_inputs`, what `yarn_production_archive` archives from, which requires `supported_architectures` to name `os`, `cpu` and `libc`; see [Offline production archives](#offline-production-archives). |
| `hoisted` | `False` | Whether to give `:hoisted`, the whole project's hoisted layout as data over the install's package artifacts, which requires `supported_architectures` to name exactly one `os`, `cpu` and `libc` and refuses `build`; see [Hoisted layout](#hoisted-layout). |
| `verify_links` | `True` | Whether to hold every dependency link the install wrote to the one Yarn's model of the project gives it; turn it off only when a Yarn release places links differently from what the check expects; see [Link check](#link-check). |
| `distribution` | `yarn` | The `yarn.distribution` repository whose Yarn lays the packages out. |

The repository provides `:node_modules`, carrying `YarnNodeModulesInfo` from
`@parkrevil_rules_yarn//yarn:providers.bzl`. `:pin` is in a repository of its
own, `@<name>_pin`. The repository also provides a
target per direct dependency of the root and of each workspace, named after
the link Yarn writes for it — `:node_modules/<name>`,
`:<workspace>/node_modules/<name>` — and per scope among them,
`:node_modules/@<scope>`. Each holds the dependency's link, every installed
package it reaches through Yarn's links, and its `.bin` entries, and carries
`YarnNodeModulesInfo` for that part, its `root` the `node_modules` directory
the link is in. A dependency on another workspace, or on a `link:`
directory, has no target of its own: it is reached through a workspace's
target. These targets cut what is built, not what is fetched: every pinned
tarball is still downloaded.

Each workspace also has a target, `:<workspace>/workspace`, and the root has
`:workspace`. These are `manual` and need `sources`; building one without it
fails, naming that attribute. With `sources`, the repository copies the
project's files into its tree at their paths relative to `package_json`, one
action per workspace, and creates the links Yarn writes from the root or a
workspace to another workspace or to a `link:` directory. A workspace's target
holds its files and links, the installed packages its dependencies reach, the
part of the root and of every workspace enclosing it (Node.js walks up to
their `node_modules`, and configuration such as a base `tsconfig.json` is read
from the root), and the part of each workspace it links to. A `link:`
directory that is not a workspace belongs to the workspace holding it, or to
the root, so linking to it reaches that workspace's part, whose `node_modules`
Node.js finds from the directory's real path. Two workspaces depending on each
other each hold the other. Its `YarnNodeModulesInfo.root` is the workspace's own
`node_modules`. Building it builds and copies nothing it does not hold, and
editing one workspace's files copies nothing for a target that does not reach
it. `:node_modules` and the targets per direct dependency are the same with or
without `sources`, and hold no link into the project.

Analysis of `:project`, and so of every workspace's target, fails naming the
file for a source outside the project's directory, in another repository,
under a `node_modules` or `.yarn` directory, at a name the install
repository's root already holds, at the same project path as another source,
or that is a `yarn.lock`: the project's (a package-script run's lockfile is
the one the install read, from which it laid the tree out) or
one below it (Yarn would take its directory as the project root); and
naming the link for a `link:` directory holding no file among
`sources`. A source that is a directory fails its copy action, naming it. When an install
is refused, [its fetch fails](#when-an-install-is-refused), and no target exists.

### `yarn_run` (rule)

| Attribute | Default | Description |
| --- | --- | --- |
| `workspace` | required | The workspace's target, `@<install>//:<workspace>/workspace`, or `@<install>//:workspace` for the root. The rule must be in that workspace's package. |
| `script` | required | One of the workspace's own `package.json` scripts. |
| `args` | `[]` | Arguments after the script's name, as given: nothing is expanded. |
| `outs` | `[]` | Files the script writes, relative to the workspace. |
| `out_dirs` | `[]` | Directories the script writes, relative to the workspace. At least one output, among both, is required. |
| `srcs` | `[]` | Further inputs, placed at their paths in the project. |
| `placed` | `{}` | Further inputs at paths you choose: a map from a target giving one file or directory to its path in the project. |
| `env` | `{}` | Variables added to the script's environment, except those the run, Yarn or Bazel's test protocol sets. |
| `ci` | `True` | Whether `CI` is `true`; `False` leaves it unset. |
| `reached_workspaces_only` | `False` | Whether the run's project has only the `package.json` files and locked dependencies of the workspaces its own reaches, so that a change to another does not run the script again. Not for a script that checks the whole project; see [Running again only when something it reaches changes](#running-again-only-when-something-it-reaches-changes). The root, and any workspace whose directory holds another's, always has every workspace. |

### `yarn_run_test` (rule)

The attributes of `yarn_run` but `outs`, `out_dirs` and `srcs`, with `data`
for further inputs. Its `args` are the ones every test has: Bazel expands
`$(location)` and Make variables in them and splits them as a shell would,
and adds `--test_arg`s after them. The test's status is the script's.
`shard_args` (`[]`) are the arguments that have the script run one shard of the
test, with `{shard}` and `{total}` filled in; see
[Splitting a test into shards](#splitting-a-test-into-shards).

### `yarn_declarations` (rule)

| Attribute | Default | Description |
| --- | --- | --- |
| `workspace` | required | The workspace's target, `@<install>//:<workspace>/workspace`, or `@<install>//:workspace` for the root. |
| `tsconfig` | required | The TypeScript configuration, whose `compilerOptions` apply. |
| `srcs` | `[]` | The workspace's sources, with the hand-written declarations and JSON among them, all given to dependents. A target with neither these nor `test_srcs` is refused. |
| `test_srcs` | `[]` | Sources type-checked with them, whose declarations are left out. |
| `globals` | `[]` | Declaration files from anywhere in the project that declare globals or modules for this compilation. |
| `data` | `[]` | Files `tsconfig` extends, and others a source reaches, at their paths in the project. |
| `deps` | `[]` | The `yarn_declarations` of each workspace this one imports. |
| `root_dir` | `""` | The directory of the workspace that `out_dir` stands for, as `rootDir`. |
| `out_dir` | `""` | Where in the workspace the declarations belong. |
| `javascript` | `False` | Whether to emit JavaScript too, in the `javascript` output group. |

It provides `YarnDeclarationsInfo`, and its default output is the directory of
declarations.

### `yarn_production_archive` (rule)

| Attribute | Default | Description |
| --- | --- | --- |
| `install` | required | `@<install>//:production_inputs`, of an install with `production_cache = True`. |
| `workspaces` | `[]` | Workspaces to archive the dependencies of, by package name. Empty, all of them. |
| `libc` | none | `glibc` or `musl`, required for a Linux target platform and refused for any other. |
| `production` | `True` | Whether development dependencies are left out. |
| `manifests` | `{}` | Manifests to use in place of the project's: a map from a target giving one file to the path of the `package.json` it replaces. One may only leave dependencies out, in the fields an install reads and those in its `manifest_fields`, or in every field where the install reads the workspace's `package.json` whole ([What installs again](#what-installs-again)). |

It gives one file, `<name>.tar.gz`.

### `yarn_native_build_toolchain` (rule)

| Attribute | Default | Description |
| --- | --- | --- |
| `arch` | required | `x64` or `arm64`, the CPU of the Linux platform that builds [native modules](#native-modules) for itself. |
| `make` | required | GNU make, a program that runs on that platform: a file, or a target that builds one. |

Give it to a `toolchain` of type
`@parkrevil_rules_yarn//yarn/native:toolchain_type`. `@parkrevil_rules_yarn//yarn/native:glibc`
and `:musl` are the constraints for its C library; see
[Another make, or a platform with musl](#another-make-or-a-platform-with-musl).

### `yarn_binary` (rule)

| Attribute | Default | Description |
| --- | --- | --- |
| `yarn` | required | The Yarn JavaScript entry point, such as `@yarn`. |

The rule builds a launcher that runs the Yarn entry point with the `node` file
from the `@rules_nodejs//nodejs:runtime_toolchain_type` toolchain. The launcher:

- never falls back to host Node.js, Yarn, or Corepack;
- ignores a project's `yarnPath` setting, so the selected distribution runs;
- turns Yarn's telemetry off;
- runs Yarn in `BUILD_WORKING_DIRECTORY` under `bazel run`, and in the current
  directory when the built executable is run directly;
- passes arguments through without shell re-interpretation and preserves Yarn's
  output streams and exit status.

If the entry point target carries its own runtime files, such as a `filegroup`
with `data`, they stay in the launcher's runfiles. The launcher exports
`RUNFILES_DIR` or `RUNFILES_MANIFEST_FILE`, as absolute paths, as Bazel's
runfiles library found them; resolve the entry point's other runfiles through
them. `process.argv[1]` is the entry point as the runfiles resolved it, which
through a manifest is its path in the output tree, beside none of the others.

Analysis fails if the resolved Node.js runtime toolchain provides only a host
path instead of a file.

`yarn_binary` takes the distribution as a label rather than resolving it through
a toolchain type, unlike the `register_toolchains` pattern `rules_nodejs` uses
for the Node.js runtime. A Yarn bundle is platform-independent
JavaScript — one artifact per version, with nothing for toolchain resolution to
select between — so a toolchain would add a registration step and a resolution
failure mode without deciding anything. The Node.js runtime, which is
platform-specific, does come from a toolchain.

## Tested configuration

Checked on 2026-09-20 on Linux x86_64:

| Component | Version |
| --- | --- |
| Bazel | 9.2.0, and 8.3.0 as the oldest supported |
| Yarn | 4.18.0 |
| Node.js | 24.21.0 |
| `rules_nodejs` | 6.7.5 |
| `rules_shell` | 0.8.0 |
| `bazel_skylib` | 1.9.2 |
| `rules_cc` | 0.2.17 |
| `rules_python` | 1.9.0 |
| GNU make (conda-forge build 2) | 4.4.1 |
| `llvm` (the C/C++ toolchain `e2e/install` registers) | 0.8.27 |

The rows for `rules_cc`, `rules_python` and `llvm`, which only
[native modules](#native-modules) use, were checked on 2026-12-09 on Linux
arm64 and, under emulation, x86_64, with Bazel 9.2.0 and 8.3.0. The GNU make was
checked on 2026-12-27 on Linux arm64, with Bazel 9.2.0 and 8.3.0.

`parkrevil_rules_yarn` declares `bazel_compatibility = [">=8.3.0"]`, the
release where the repository API it uses arrives. Bazel refuses an older
version while it resolves the module graph, so you get a message naming this
ruleset rather than an error from inside it.

### Windows

A build started on Windows, on x86-64 or ARM64, gets the install that Linux and
macOS get when `supported_architectures` names the platforms.

| | On Windows itself | From Windows, on a Linux executor |
| --- | --- | --- |
| `yarn.install` and its packages | yes | yes |
| `yarn_run` | yes | yes |
| `yarn_run_test` | no: its launcher is a Bash script | yes |
| `yarn_declarations`, `yarn_production_archive` | no: analysis fails, saying so | yes |
| `yarn_binary`, the pin target | no: the same launcher, which `bazel run` starts on the host | |
| Native modules | no: built for Linux and on it alone | not tried |

A `yarn_run` for Windows itself whose tree holds a package for Windows, such as
`esbuild`'s, fails where the install names Linux alone, as [on any host](#installing-a-projects-dependencies):
name Windows too. With `--platforms` naming Linux it builds, but still runs on
Windows where no Linux executor is registered, so it must not start such a package.

For the second column, [`tests/host_parity`](tests/host_parity) shows that Windows
gives each action the command and inputs that Linux gives it, but for those that
write a runfiles tree on the host. The same project's script, test, declarations and
archive were also run from Windows and from Linux on a remote executor of Linux
(NativeLink 1.10.3, Bazel 9.2.0), and each action had the same digest from both.

`yarn_declarations` and `yarn_production_archive` ask Bazel for an execution
platform of Linux or macOS. With a remote executor's registered, a build on Windows
sends them there, whatever the order of the platforms. With none, their targets fail
analysis. To have `//...` skip one in a build for Windows, give it:

```starlark
target_compatible_with = select({
    "@platforms//os:windows": ["@platforms//:incompatible"],
    "//conditions:default": [],
}),
```

On Windows an install needs Bazel 8.6.0 or later, and in `.bazelrc`:

```
startup --windows_enable_symlinks
```

Bazel and `yarn_run` then make symbolic links, which the account must be allowed
to: Developer Mode gives that right.

On Windows, any program that a package or a script starts needs
[`LongPathsEnabled`](https://learn.microsoft.com/en-us/windows/win32/fileio/maximum-file-path-limitation),
since paths of installed files pass the limit of 260 characters. The rules' own
file access does not depend on it: Node.js and Bazel use `\\?\` paths, which have no
such limit. The setting does not lift the limit on the directory a program is
started in: with one over 260 characters `CreateProcess` fails on any host. Node.js
and Bazel then give it the directory's short (8.3) name, where the volume has one.
In one project of 3,193 packages, with Bazel's default output directory,
65,054 of 196,028 files are over the limit, and the longest path has 378 characters;
in the layout before [store paths](#store-paths) had the package's name, it was
16,038 files and 334 characters. A short `--output_user_root` makes such paths
fewer, but does not remove them. GitHub's Windows images have the setting on, so
this repository's CI does not test a build without it.

For hosts to share a remote cache, and for a test sent from Windows to a Linux
executor, some things must not be left to the host:

- Line endings. Git for Windows may check files out with CRLF, and Bazel then sees
  other files. Put `* text=auto eol=lf` in the project's `.gitattributes`.
- The name of the output directory, which is in every command and which Bazel takes
  from the host's CPU. Use one of these two, the same on every host that shares the
  cache, in the configuration of a build for Linux:

  ```
  # Either: the CPU's name, `k8` for x86-64. Bazel 9.2.0 calls `--cpu` deprecated.
  build:linux-remote --cpu=k8
  build:linux-remote --host_cpu=k8

  # Or: the name of the target in `--platforms`, which has to be set too. The flag
  # is experimental, and how it names the directory may change with Bazel.
  build:linux-remote --experimental_platform_in_output_dir
  ```

- The environment and shell of tests, which Bazel and `rules_shell` take from the
  host's system. In the same configuration:

  ```
  build:linux-remote --enable_runfiles
  build:linux-remote --action_env=PATH=/bin:/usr/bin:/usr/local/bin
  build:linux-remote --repo_env=BAZEL_SH=/bin/bash
  # The default from Bazel 9 on: this PATH is not for what runs on the host.
  build:linux-remote --incompatible_repo_env_ignores_action_env
  ```

[`e2e/smoke`](e2e/smoke) is a consumer module that uses only the public API,
[`e2e/install`](e2e/install) installs a real project with `yarn.install`,
[`tests/host_parity`](tests/host_parity) is installed on Linux, macOS and Windows
and compared, and [`tests/bcr`](tests/bcr) is the one the registry presubmit runs.

## Scope

`yarn_binary` runs the Yarn CLI and nothing more: a command you run through it
gets no caching, sandboxing, or dependency-installation guarantees from Bazel,
and Yarn reads and writes your project, its caches, and the network exactly as
it does outside Bazel.

`yarn.install` is the part with guarantees: it installs the lockfile's
dependencies as Bazel artifacts, as described above. It does not run your
dependencies' build scripts, other than the native modules `build` names.

`yarn_run` and `yarn_run_test` run your workspaces' own `package.json`
scripts as Bazel actions and tests over what `yarn.install` laid out, with
declared inputs and outputs, in an environment and configuration of their
own; [Running package scripts](#running-package-scripts) says what they do
not isolate.

## Releases

Releases are cut by `.github/workflows/tag.yaml`, as in
`bazel-contrib/rules-template`: daily, and whenever it is run by hand from the
Actions tab, it works out the next version from the Conventional Commits since
the last release — a `feat` a minor version, a `fix` a patch, anything else
none — tags it, builds the release with its documentation archive, and opens
the Bazel Central Registry pull request as a draft for the author to mark
ready. The daily run waits two weeks after a release. A breaking change calls
for a major version, which it reports and leaves to a person: pushing that tag
— or the version they choose — releases it, and until then no minor or patch
release is cut, since the commits since the last release include the breaking
one. The tag must be lightweight: `git tag --no-sign <tag> <commit>`, with
none of `-a`, `-s`, `-u`, `-m` or `-F`, and `--no-sign` so that a
`tag.gpgSign` setting does not sign it. `ccv` cannot see an annotated tag, so
it would keep counting the breaking commit, and the release workflow refuses
one.

## License

[Apache License 2.0](LICENSE), the license of the rulesets this one builds on.
