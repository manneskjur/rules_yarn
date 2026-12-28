---
type: architecture
title: Installing a project's dependencies
description: How yarn.install turns a project's yarn.lock into Bazel artifacts — the pin file, one integrity-checked repository per tarball, a layout repository rule whose driver runs the pinned Yarn offline against a loopback server, one artifact per package, workspace targets, project plugins, production closures and archives, the hoisted layout, native modules, and what is refused or not claimed.
tags: [yarn-install, repository-rule, module-extension, integrity, isolation, node-modules]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-28T21:53:13.680Z
sources:
  - id: openwiki-source-164e2da859b5277df81c7d94
    resource: repo://.github/workflows/ci.yml
  - id: openwiki-source-6baa3bd517a8e6434ec03836
    resource: repo://e2e/install/BUILD.bazel
  - id: openwiki-source-9c4e78980d8d26ff68f9e119
    resource: repo://e2e/install/provider_root.bzl
  - id: openwiki-source-d92bdd4d3d554717b6869e2d
    resource: repo://MODULE.bazel
  - id: openwiki-source-03662065236e6ed9cea07f6b
    resource: repo://openspec/changes/archive/2026-10-05-extract-packages-from-tarballs/design.md
  - id: openwiki-source-73fd324955f975c877a99db0
    resource: repo://openspec/changes/archive/2026-10-05-extract-packages-from-tarballs/tasks.md
  - id: openwiki-source-60333732fb171617af73e98d
    resource: repo://openspec/changes/archive/2026-10-05-install-yarn-dependencies/design.md
  - id: openwiki-source-8fb8a65196be59b25e803b94
    resource: repo://openspec/changes/archive/2026-10-05-install-yarn-dependencies/tasks.md
  - id: openwiki-source-a0e9e37d6ba8d0611e0d9fb0
    resource: repo://openspec/changes/archive/2026-10-07-per-package-targets/design.md
  - id: openwiki-source-9e003ae0d9981e801dc26d77
    resource: repo://openspec/changes/archive/2026-10-07-per-package-targets/tasks.md
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-9a91a83dd4bc53f46418d7c5
    resource: repo://tests/install/build_start_test.js
  - id: openwiki-source-f45ade4089a2193f7ab45fab
    resource: repo://tests/install/builds_test.js
  - id: openwiki-source-3ce7f56f250315f8c4bfb8d8
    resource: repo://tests/install/check_test.js
  - id: openwiki-source-3a9d47c216ac83ae687d3e65
    resource: repo://tests/install/driver_test.js
  - id: openwiki-source-e2f407b8e02db47e00a29b1f
    resource: repo://tests/install/layout_test.js
  - id: openwiki-source-5acd8082cf092648ed8281d5
    resource: repo://tests/install/offline_production_test.js
  - id: openwiki-source-39d80a90adacb50308a03b39
    resource: repo://tests/install/pin_test.js
  - id: openwiki-source-35bcb6a38aebd8c48a15fbfe
    resource: repo://tests/install/plugin_test.js
  - id: openwiki-source-1340e180358c3a9c414f3567
    resource: repo://tests/install/production_test.js
  - id: openwiki-source-eaed2efce41053a555a6b9ea
    resource: repo://tests/install/project_plugins_test.js
  - id: openwiki-source-e5d186e5fdb504f338ac5685
    resource: repo://tests/install/refusal_test.bzl
  - id: openwiki-source-98c4bda972869144ad90424d
    resource: repo://tests/install/refused_dependencies_test.bzl
  - id: openwiki-source-415bb2e0a111fe407ae288aa
    resource: repo://tests/install/standins_test.js
  - id: openwiki-source-de9ac9bca103f5df1400a559
    resource: repo://tests/install/watched_test.js
  - id: openwiki-source-53b66d1561a1f14e64157673
    resource: repo://tests/install/workspaces_test.js
  - id: openwiki-source-3acfc65272985ab92f4e511f
    resource: repo://tests/install/yarnrc_test.js
  - id: openwiki-source-ca84f08526069556e5f272aa
    resource: repo://tests/install/yarnrc_yarn_test.js
  - id: openwiki-source-dbc74d28193fcb310b3e1626
    resource: repo://tests/integration/BUILD.bazel
  - id: openwiki-source-25f63b030c3f0e2fac6bb9a3
    resource: repo://tests/integration/declarations_test.sh
  - id: openwiki-source-378087b1724aef33a09daa50
    resource: repo://tests/integration/hoisted_test.sh
  - id: openwiki-source-a8c6f39f704289cd0efe3214
    resource: repo://tests/integration/install_builds_test.sh
  - id: openwiki-source-e2e99d3eb3cf1145a3ed3982
    resource: repo://tests/integration/install_checksums_test.sh
  - id: openwiki-source-2f089f7584e76281bcd306ba
    resource: repo://tests/integration/install_defaults_test.sh
  - id: openwiki-source-dfd323321c7dcb1ab1899410
    resource: repo://tests/integration/install_discovery_test.sh
  - id: openwiki-source-ca2861281fbd246dd3d023e8
    resource: repo://tests/integration/install_pin_file_test.sh
  - id: openwiki-source-69f69e286af84c142fbcc7cf
    resource: repo://tests/integration/install_plugins_test.sh
  - id: openwiki-source-6584b7cfe049162746e781bb
    resource: repo://tests/integration/install_projection_test.sh
  - id: openwiki-source-bbb5bcd1f33855c01068e6e3
    resource: repo://tests/integration/install_refusals_test.sh
  - id: openwiki-source-922de84fd4dc63d2d7137214
    resource: repo://tests/integration/install_reproducible_test.sh
  - id: openwiki-source-a2cf499d57dc0c9c0657dbbb
    resource: repo://tests/integration/install_standins_test.sh
  - id: openwiki-source-0ecae0a713b810a3bd4ff8b3
    resource: repo://tests/integration/install_tarballs_test.sh
  - id: openwiki-source-24cd100d0b69e38c82893ab4
    resource: repo://tests/integration/install_targets_test.sh
  - id: openwiki-source-4c430b26de6651bd42871913
    resource: repo://tests/integration/install_workspaces_test.sh
  - id: openwiki-source-d7c777912a102c1d37cede94
    resource: repo://tests/integration/production_archive_test.sh
  - id: openwiki-source-7f156bf8fa9955bd090fbdee
    resource: repo://tests/integration/production_refusals_test.sh
  - id: openwiki-source-bea5717eda229b5bce3e4d21
    resource: repo://tests/integration/production_test.sh
  - id: openwiki-source-9a6b944b8db33142d18aee3f
    resource: repo://tests/integration/run_inputs_test.sh
  - id: openwiki-source-42981ea0954eb383eb145853
    resource: repo://tests/integration/store_paths_test.sh
  - id: openwiki-source-e695292453eba6cc722e291e
    resource: repo://yarn/native/BUILD.bazel
  - id: openwiki-source-7d7229657c986494ef010b00
    resource: repo://yarn/private/declarations/declarations.bzl
  - id: openwiki-source-e8d8326f8a04a478f4895424
    resource: repo://yarn/private/extensions.bzl
  - id: openwiki-source-0a3b1034f06d7d11f2f65afd
    resource: repo://yarn/private/install/archive.js
  - id: openwiki-source-358a8e7dfaea92e8dbd35b18
    resource: repo://yarn/private/install/build.js
  - id: openwiki-source-f7a60a0e19bfe112def60d16
    resource: repo://yarn/private/install/build.sh
  - id: openwiki-source-986486eaa102b6fdc2db8545
    resource: repo://yarn/private/install/builds.js
  - id: openwiki-source-c1e215f3cfa9ac9fdb59b5b5
    resource: repo://yarn/private/install/check.js
  - id: openwiki-source-fa80dfa9d053206fdf5a7f9e
    resource: repo://yarn/private/install/driver.js
  - id: openwiki-source-7a214e1441b92687e338af66
    resource: repo://yarn/private/install/layout.js
  - id: openwiki-source-9e1e67b90ea3e259fedb1f39
    resource: repo://yarn/private/install/node_modules.bzl
  - id: openwiki-source-0d62f35222cb697418b5f7ff
    resource: repo://yarn/private/install/offline_production.bzl
  - id: openwiki-source-e6de4dfc0de4c8baadacc969
    resource: repo://yarn/private/install/offline_production.js
  - id: openwiki-source-f178751c97048e9fbd3613dd
    resource: repo://yarn/private/install/pin.cjs
  - id: openwiki-source-9234334cd558bbaaca374087
    resource: repo://yarn/private/install/pinned_file.bzl
  - id: openwiki-source-6842649418fe2683b0a481b8
    resource: repo://yarn/private/install/plugin.cjs
  - id: openwiki-source-4946fe38c1280de2010c6ba7
    resource: repo://yarn/private/install/production.js
  - id: openwiki-source-632a20b96f86d64d1e5767a5
    resource: repo://yarn/private/install/project_repository.bzl
  - id: openwiki-source-749fc1901ac12c63ef7bd85f
    resource: repo://yarn/private/install/project.js
  - id: openwiki-source-6da6376cacb3a4c5f3725a78
    resource: repo://yarn/private/install/repository.bzl
  - id: openwiki-source-2e245e3b3302b17bbd848ae8
    resource: repo://yarn/private/install/scripts.js
  - id: openwiki-source-2490af0f0965c82943422ce4
    resource: repo://yarn/private/install/stage.bzl
  - id: openwiki-source-34360ff839ca36e32b776410
    resource: repo://yarn/private/install/standins.js
  - id: openwiki-source-4ea75ec50617436e212f308e
    resource: repo://yarn/private/install/syml.js
  - id: openwiki-source-bf79b2e0e01f2ead3871382e
    resource: repo://yarn/private/install/tarball.bzl
  - id: openwiki-source-04afe49502b50a3965650a1b
    resource: repo://yarn/private/install/unpack.js
  - id: openwiki-source-17487a07a18559614bffff8e
    resource: repo://yarn/private/install/yarnrc.js
  - id: openwiki-source-4a8aac35345f6fe313b4b1d6
    resource: repo://yarn/private/native/BUILD.bazel
  - id: openwiki-source-074fc09fbf1b1810df7f1c5d
    resource: repo://yarn/private/native/conda.bzl
  - id: openwiki-source-e14eca2d12c6968d1f0b91c9
    resource: repo://yarn/private/native/native.bzl
  - id: openwiki-source-558fc398edf73c4ee97ac834
    resource: repo://yarn/private/posix/BUILD.bazel
  - id: openwiki-source-53eb8da0d208f3804b86fc9e
    resource: repo://yarn/private/posix/posix.bzl
  - id: openwiki-source-60f4d0e18953b7fc477fc496
    resource: repo://yarn/providers.bzl
generated: { by: "claude-code", at: "2026-12-28T21:53:13.680Z" }
---

# Installing a project's dependencies

`yarn.install` answers a different question from the distribution pipeline:
not which Yarn a build gets, but which packages a Yarn project's lockfile
installs, and how each is proven to be the package the lockfile names. It runs
in Bazel's external dependency phase like the distribution does, and ends in
ordinary build actions.

The shape is four steps: pin, fetch, lay out, unpack. Bazel does every
download; Yarn does only the layout, offline; the result is one artifact per
package. Everything else on this page — workspace targets, production
closures, archives, the hoisted layout, native modules — is built on that
result.

## Responsibility split

| Step | Owner | Output |
| --- | --- | --- |
| Which installs exist, one repository per pinned file | `yarn/private/extensions.bzl` | `yarn_tarball` and `yarn_pinned_file` repositories, and one `yarn_pin_repository`, one `yarn_project_repository` and one `yarn_install_repository` per install |
| Fetching one tarball by its pinned integrity | `yarn/private/install/tarball.bzl` | `package.tgz` |
| Fetching one project plugin or plugin request by its pinned SHA-256 | `yarn/private/install/pinned_file.bzl` | the file, or for an optional one a status |
| Finding the workspaces and writing each `package.json`, whole and with only the fields an install reads | `yarn/private/install/project_repository.bzl`, with `driver.js` and `project.js` | the repository `<name>___project`, or refusals |
| Staging the project's inputs | `yarn/private/install/stage.bzl`, for the install and the pin target alike | the staged project, or refusals |
| Laying the project out and generating the targets | `yarn/private/install/repository.bzl` and `driver.js` | `layout.json`, an archive of each package not made from its tarball alone, a generated `BUILD.bazel` |
| Reading and checking the project inside Yarn | `yarn/private/install/plugin.cjs` and `check.js`, a Yarn plugin the driver loads | the refusals, the packages to install and which of them the install downloads, the installed layout |
| Turning the layout into artifacts | `yarn/private/install/node_modules.bzl` | one directory artifact per package, one symlink artifact per link |
| Writing the pin file | `yarn/private/install/pin.cjs`, run as `@<name>_pin//:pin` | the project's pin file |

## Step 1 — the pin file

Yarn's lockfile records a checksum for most packages, but it is a checksum of
Yarn's own cache archive, not of the registry tarball, and it is absent for a
package that only some platforms use. So the lockfile alone cannot tell Bazel's
downloader what bytes to expect. The pin file does: for every `npm:` entry of
the lockfile, a tarball URL and a SHA-512 integrity.

`bazel run @<name>_pin//:pin` writes it. The pinned Yarn reads the lockfile's
entries. The pins the file already has of them are kept, each only under exactly
the resolution Yarn writes in the lockfile, so one of a patched package, a URL or
git is never taken for the registry's package of that name and version. A
malformed pin, or one whose URL may carry a credential, is not kept, and the target
says which and why, without the URL. `-- --all`
keeps none, and any other argument is refused. The file written does not show
which pins were kept.

For the other entries, rules_yarn's plugin asks the registry for each package's
metadata through Yarn's own `npmHttpUtils`, sixteen entries at a time. The
developer's settings for the checkout apply, so the project's registry, scopes
and credentials are the ones `yarn install` uses. An entry whose exact version
the registry does not publish is an error. The integrity is the registry's
published SHA-512; only a package whose registry publishes none is downloaded
and its bytes hashed, and the target names such packages when it asks for them. The file is written
sorted, as version 1.

Yarn never runs in the checkout. It starts in a scratch directory with the
developer's environment and reads the checkout's settings from there. It loads
the plugins the checkout lists only when the install admits every one of them;
see [Project plugins](#project-plugins). A scratch directory inside the
checkout, or below any configuration file but the home one, is refused, since
that file's plugins would run too. The target writes nothing to the checkout
but the pin file, which it replaces by renaming a whole file over it.

The pin file is committed, so a URL that may carry a credential is refused
rather than written, and URLs in messages are redacted. The values of the
developer's secret Yarn settings are looked for in the URL as written, as a URL
parser reads it and after each decoding of its escapes; a URL escaped more than
16 times over is refused. A secret in a host's name, or encoded in another way
than by percent-escapes, is not seen, but for the base64 of an `npmAuthIdent`, padded
or not, in the standard or the URL-safe alphabet; the README lists the rest.

The install's messages show a plugin's `spec`, and the URL of a pinned download,
without a credential too, though it does not read those settings, so a token in a
URL's path is shown. The real `spec` is only for finding the download. An error
about a `.yarnrc.yml` that is not YAML says what is wrong and where, and gives none
of the file. Bazel prints repository names, so a pinned file's repository is named after
the URL as messages show it and the file's SHA-256, and nothing hidden.

That is trust on first download: the digest is whatever the registry
published when the developer pinned, recorded and reviewed in version control,
as npm and pnpm lockfiles record theirs. A kept pin that is wrong is caught by the
lockfile's `checksum`, where there is one. Where there is none, the pin is the only
check, and `-- --all` asks for it again.

The pin target is a `yarn_binary` in a repository of its own, which depends
on no pinned file, so it builds even when a pin is stale or the install
cannot be fetched. It stages the project with the install's own code, so it
refuses the same workspaces, settings file and missing lockfile with the same message, and Yarn sees the
same fields of each `package.json` there.

## Step 2 — one repository per tarball

The extension reads the pin file with `module_ctx.read`, so changing it re-runs
the extension, and creates one `yarn_tarball` repository per pin. Each does a
single `repository_ctx.download` with the pinned integrity. That puts every
package through Bazel's downloader: the repository cache, `--distdir`,
`--downloader_config`, credential helpers and `.netrc` all apply, and a
digest that does not match fails the fetch. These repositories are marked
reproducible, which is true because their content is fixed by digest.

What a project plugin needs is pinned in the same file, by SHA-256, and gets a
repository each; see [Project plugins](#project-plugins).

A pin file that is missing, empty or not a pin file yields no tarball
repositories rather than an error at this stage; the install repository
reports what is wrong, and the pin target still works. The extension watches
the file, so writing it re-runs the extension.

## Step 3 — checking and laying out

### What installs again

Bazel fetches a repository again when a file it watched changes at all; it
cannot watch part of a file. So a repository of its own, `<name>___project`,
stands between the checkout and the install. It finds the workspaces, watches
their manifests and every place a workspace could appear, and writes each
`package.json` twice: whole, and with only the fields Yarn resolves, links and
lays a project out by. `project.js` lists those fields. Of the manifests,
the install watches only the copies it takes from this repository, and any that
`plugin_inputs` names. An install that loads no Yarn plugin of the project takes
the projected ones. For it, an edit of `scripts`, `exports` or `sideEffects`, of
the file's white space or of the order of its top-level fields leaves the projected file as it was, so it starts Yarn
once to find the workspaces and installs nothing. An edit of `version`, a
dependency or another listed field installs again.

The pin target and the offline archives read the same copies. Package
scripts do not: `yarn_run` and `yarn_run_test` have the whole files, and take
the script names from this repository too, so a new script needs no install
where the manifests are projected.

A Yarn plugin of the project may read any field. So an install with
`local_plugins` or `external_plugins` takes the whole files, and any edit of one
installs again. `project_manifests = True` asks for the projection there too. A
plugin then finds a field that is not listed missing, unless one of two
attributes provides it:

- `manifest_fields` names further fields to keep in every workspace's manifest;
- `plugin_inputs` may name a workspace's `package.json`, which is then staged
  whole, so any edit of it installs again.

The list of fields was read from Yarn 4.18.0's source. A test records what the
pinned Yarn's `Manifest.load` reads, and fails for a field that is neither kept
nor listed as dropped. It does not see a field read only when another has a
value, or one that other code of Yarn's reads from the raw manifest.

### Staging and running the driver

The install repository copies the project's inputs into a staged
project — `yarn.lock`, each patch file the plan finds that it applies, each file in `plugin_inputs`, and the
root's and each workspace's `package.json` as `<name>___project` projected it —
and watches each, so changing any of them installs again. The project's `.yarnrc.yml`, if
there is one, is copied beside the staged project and watched, and the pin file
is watched where it is. The three default to `yarn.lock`, `.yarnrc.yml` and
`yarn_pins.json` beside `package_json`. When `yarnrc` is not given, a
`.yarnrc.yml` between the project and the root of its Bazel repository fails the
fetch, since Yarn would read it too and the install takes one file. The repository also watches the driver and
every module the driver loads, because changing only JavaScript in a
rules_yarn upgrade must reinstall too, and `repository_ctx.path` alone does
not watch a file; a test checks that list against what the driver actually
loads. The Yarn bundle, Node.js and js-yaml are watched for the same
reason. Bazel's whole environment is removed before the driver runs, but for
`SystemRoot` on Windows, and `TEMP`, `TMP` and `TMPDIR`, by which Node.js finds its
temporary directory, name one inside the repository, which the driver checks.

The driver has four modes, run in this order: `workspaces` finds the
project's workspaces, `plugins` lists the Yarn plugins its configuration
loads, `plan` checks it, and `install` lays it out. The first runs in
`<name>___project`, and in the pin repository for the pin target; the install
repository runs the other three.

### The project is read by Yarn itself

The checks need answers only Yarn has: what a resolution means, which packages
an architecture leaves out, where the linker put a package. The driver gets
them from the selected Yarn through a Yarn plugin of the ruleset's own,
`plugin.cjs`, which the generated configuration lists. Its commands run inside
that Yarn and use the API Yarn gives plugins. If the plugin is missing, cannot
be loaded or writes nothing, the install fails and says so.

### Workspaces are discovered, not declared

Nothing in the declaration lists the workspaces. The `workspaces` mode has
Yarn find them from the root `package.json`, as `Project.find` does, with none
of the checkout's configuration read. A workspace outside the project is
refused.

A workspace that appears later must be noticed too. For each
`workspaces` pattern, `stage.bzl` watches the listing of every directory a
glob segment could enter and the `package.json` of every directory it could
match, whether or not it exists. A symbolic link to a directory anywhere a
pattern could pass through is refused: Yarn's glob would follow it, and a
change behind it would go unseen. A link to a file outside the project is
refused as well. So is a pattern that is absolute, on a Windows drive (`C:/`)
too, leaves the project, or goes up (`..`) after a glob. The cost falls on `**`
patterns, which watch every file below them.

A refused workspace or patch fails the fetch, as every refusal does. So does a
manifest or a lockfile Yarn cannot read: finding the workspaces reads both, and
when only `yarn.lock` has changed since they were found, the install reads it.
Bazel keeps no failed fetch, so the next build stages again.

### Plan

The plan reads the carried settings and the pins, then has Yarn read a copy of
the staged project and resolve it from the lockfile alone. It refuses, by
name:

- a Yarn 1 lockfile, or one without `__metadata`;
- a cache key that is not the one the selected Yarn computes for the
  project's compression level, so a lockfile written for another cache format
  is not installed;
- a `packageManager` naming another Yarn or another tool;
- any resolution other than `npm:`, `patch:` on an `npm:` package,
  `workspace:`, or `link:` to a directory inside the project that is not under
  `node_modules` or `.yarn`;
- a workspace `yarn.lock` resolves that the project does not have;
- workspaces in the staged copy, as Yarn reads it, that are not those found in
  the checkout;
- an entry carrying its own archive URL;
- a patch file that is outside the project, or, as the repository stages it after
  the plan, missing;
- a pin file that is malformed or does not match the lockfile, each with the
  command that fixes it;
- a `lockfileFilename` in `.yarnrc.yml` that names another file than the
  install's lockfile, a setting of Yarn 2 and 3 that Yarn 4.18.0 refuses;
- a setting in `.yarnrc.yml` that belongs to a loaded project plugin, since the
  install does not carry it and the plugin would run without it;
- conditions Yarn cannot read, with Yarn's reason.

Every check reports through a list of errors rather than throwing, and the
driver's entry point turns anything a step throws into a reported error too.
A thrown error would fail the repository; a reported one leaves targets that
say what is wrong.

A Yarn that a signal ended prints nothing of why, as when a host out of memory
kills it. Wherever the install, the pin target or a production archive runs
Yarn, the failure then names the signal. Where the install, or the pin target
recording plugin requests, ran Yarn with the project's carried settings, the
failure also names each limit left out because an environment variable sets it;
see [the carried settings](#six-settings-carried-nothing-else). An archive's
names only the signal. There is one exception: when Yarn was also refused a
request, the plan, an archive, and an install that was asked for registry
metadata report the refused request and not the signal. An archive does the same
with a patch that does not apply, once Yarn has asked for the package's file.

### Install

The driver copies the staged project into a scratch directory and starts an HTTP
server on 127.0.0.1 that serves only the fetched tarballs, at exactly the paths
Yarn requests, a scope's `/` as `%2f` and the plain spelling Yarn retries with.
It writes the only configuration the install will see. One start of the pinned
Yarn, for the ruleset's plugin command `rules-yarn-prepare`, then reports the
carried settings and writes a stand-in for each package the install does not
download into Yarn's cache. Another reports the settings from the project's own
file alone, and any difference fails the install. Then Yarn runs on the
Bazel-managed Node.js with `install --json --immutable --mode=skip-build`. A request for anything not served fails the install naming it:
a metadata request means the lockfile does not resolve the project, a tarball
request means a package was not selected for installing.

Yarn's copy of `yarn.lock` must come out of the install, and of the hoisted
install, with the bytes it went in with. Two changes of Yarn's own are allowed:
a checksum written for an entry that had none, and one dropped from an entry
with `conditions`. One on a workspace's own entry, which Yarn also drops, is
refused.

### Yarn sees nothing of the host

Yarn looks for its configuration file in the project, in every directory above
it, and in the home directory, and loads any plugin such a file names. The
driver points `HOME` at an empty directory of its own, and names the
configuration file through `YARN_RC_FILENAME` with a name drawn from 128 random
bits for each run. A fixed name would hide every `.yarnrc.yml`, but Yarn would
still look for the fixed name above the project, where it could be planted
with a plugin.

The environment is a fixed table: the Node.js directory as the whole `PATH`,
private global and cache folders, the global cache and the mirror off,
immutable installs, checksum mismatches thrown, the `pnpm` linker, scripts off,
hardened mode off, `yarnPath` ignored, telemetry off. On Windows it also holds
the names Windows gives the home and temporary folders, and `SystemRoot`, the
one variable kept from the host. The configuration file
turns the network off except for 127.0.0.1, points the registry at the
loopback server, injects no environment files, and lists the ruleset's plugin,
then the project's own when they are enabled.

### Six settings carried, nothing else

The project's `.yarnrc.yml` never reaches Yarn, because Yarn acts on it at
start-up in ways a fetch must not: it runs the plugins a file's top-level
`plugins` names, and its proxies and per-host network settings route past the
loopback-only gate. Some settings do shape a locked install — without a
project's `packageExtensions`, Yarn lays its packages out differently, and the
immutable install fails only when the difference reaches the lockfile — so
four are carried: `packageExtensions`, `enableTransparentWorkspaces`,
`defaultProtocol` and `compressionLevel`.

Two more are carried that change no result: `pnpmInstallConcurrency` and
`taskPoolConcurrency`, which limit how much Yarn does at once. By default Yarn
starts as many workers as the host has processors, and a host with little
memory may kill it. The limits hold where the install runs Yarn with
the carried settings, and in the pin target's runs that record plugin requests.
The actions that run Yarn on what was installed, package scripts and production
archives, are given the carried settings without them, so a changed limit runs none of those again.

The ruleset does not interpret them. It keeps the project's document as Yarn
parsed it, removes every other top-level setting — keeping an `onConflict`
marker around the whole document if there is one — writes that back, and
checks that reading it back gives the same tree. Yarn reads that file from one
directory above the project and the install's own settings from a file in the
project, which is nearer and so decides wherever both speak; Yarn resolves the
carried settings itself. Resolving them here and writing the result would be
simpler, but Yarn reads such a result differently in several cases: a marker
around the whole document, `hardReset`, a dependency literally named
`onConflict`, nulls. A test asks the pinned Yarn for each carried setting
from the project's file and from the two files, and requires the same answer.

Yarn also judges the carried settings at every install. Before installing,
the driver writes the carried part of the project's document in its own shape
to a directory of its own and asks Yarn for each carried setting there and in
the install's configuration; Yarn must accept the first, and both answers must
agree, or the install is refused with Yarn's output. A document Yarn cannot
read is therefore refused, not installed without its settings. A marker around
the whole document whose value is not a mapping is left out of the layered
file, where it would make Yarn drop the install's own settings too.

One of the four settings that shape an install is refused when it holds `${`:
Yarn would fill it from an environment the install does not share with the
developer. A limit that holds `${` is left out instead, since it changes no
result. Yarn then runs with its default, and the fetch prints which limit it
left out and why. The cache key the
lockfile must have is asked of Yarn under the install's configuration, not
computed.

Configuration outside the project — the developer's home configuration and
environment variables — is not read at all. Where it would change what
the lockfile records, the immutable install fails; where it would change only
the layout, it is not reproduced and not detected. `packageExtensions` is the
case that matters: Yarn records the dependencies an extension adds only in the
layout, so an extension the install did not see can leave the lockfile byte for
byte the same. That is why the project's own `packageExtensions` are carried
exactly, and checked by Yarn. The project's `nodeLinker` is not carried: the
layout is always Yarn's `pnpm` linker.

### YAML is read with Yarn's own parser

The selected Yarn reads `yarn.lock` itself. What the ruleset still reads
outside a running Yarn is the project's `.yarnrc.yml` and the
`.yarn-state.yml` Yarn's `node-modules` linker writes. Yarn 4.18.0 reads YAML
with `parseSyml`, which loads text with js-yaml and the failsafe schema in
JSON mode: every scalar a string, a repeated key taking its last value. The
ruleset reads its two files the same way — js-yaml 4.3.0, the version Yarn's
own lockfile resolves at that tag, fetched by `http_archive` with the
registry's integrity, through a port of `parseSyml` that refuses the Yarn 1
format.

A reader of its own would differ from Yarn on some valid YAML — an open quote
after an anchor, a comma and a quote in a plain scalar, a no-break space that
JavaScript's `trim` removes and YAML keeps — and in `.yarnrc.yml` such a
difference silently changes which settings are carried. Reading with the same
parser removes the class rather than one instance of it, and each case
found is a test stating what Yarn reads.

### Which packages are installed

Platform-specific packages are installed for the host unless
`supported_architectures` names others, with Yarn's meaning: `os`, `cpu` and
`libc` are independent sets, so two systems and two CPUs admit four
combinations.

Yarn decides which packages that leaves out. The plan has it resolve the
project from the lockfile alone, and takes every `npm:` package in the
result except the ones Yarn disables for those architectures. Virtual
packages, which Yarn makes for peer dependencies, are not taken on their
own. So a conditional package that some dependent needs without marking it
optional is taken on every platform, and so is one that is the source of a
patch: the macOS-only `fsevents`, for example, is the source of Yarn's
built-in patch, and Yarn requests it on Linux. A package the plan missed would
fail loudly at the loopback server.

Of a package it leaves out, Yarn lays out a directory with only a
`package.json`. The plugin reports the platforms each such package is for, by
Yarn's own test, and the install's rule compares them with the target platform.
Where they match, a `YarnRefusePlatform` action stands in for the one that would
unpack the package, and fails naming the package, the platform and what to name in
`supported_architectures`. So each target that holds the package fails when it is
built, a `yarn_run` that takes the tree included, whatever platform its action runs
on, and the others build. This is how a Linux build on a Mac fails when
`supported_architectures` is left out.

A target platform with no `os` or no `cpu` constraint that Node.js has a name for
cannot be compared, so a target that holds a package left out for another reason than
its libc fails for it, naming the platform and the constraint it lacks.

A package left out for its libc alone fails nothing where the install has a libc
for Linux, because no `@platforms` constraint says the target's. Where it has none,
as when only `os` and `cpu` are named on a Mac, a package for each libc does fail. A
package that excludes one platform the install names (`"os": ["!linux"]`) is left out
for the others too, so they need an install of their own. Production closures and the
hoisted layout are not checked: they must name their platforms, and may go into a
target of another.

### Stand-ins for most packages

Yarn's `pnpm` linker takes from the lockfile where each package goes, not from
the package's files. So for most packages the install puts a stand-in in Yarn's
cache, a zip holding a `package.json` with the name and version alone, and
downloads nothing. The plugin writes it with Yarn's own `ZipFS`. It downloads only:

- the source of a patched package, which Yarn patches;
- a package named in `build`;
- a package `yarn.lock` records no checksum for although Yarn would write one,
  because Yarn works it out from the files.

It downloads every package where Yarn reads them all: with `production` or
`hoisted`, whose `node-modules` linker does, and when it loads a plugin of the
project's, whose code may. The line in the log says how many it downloaded and, for all of
them, why.

Yarn still checks the files it takes from its cache, all but those of a package
that is for some platforms only and optional everywhere, which the package's
action checks. The copy of `yarn.lock` it is given holds the stand-ins' checksums. The real
checksums, read by the plan step, go to the actions that make the packages, and
the lockfiles of package-script runs hold them. The install fails if anything
it hands on holds a stand-in's checksum, or if a package had a stand-in and is
installed nowhere. A checksum in `yarn.lock` of another cache key than the
pinned Yarn's is refused by the plan step, since Yarn itself would not see it
for a package that has a stand-in.

### The result of the layout

Yarn's `pnpm` linker writes a store of packages and links between them. After
the install, the plugin's hook reports what it wrote: each package's locator,
its location as the linker gives it, its executables as Yarn read them, and
every dependency link on disk. The driver derives from that every store
package, every link between them, every `.bin` entry of the root's and
workspaces' direct dependencies, and the links to workspaces and `link:`
directories, which are held apart because they lead into the project. When two
dependencies provide one command, the first by name keeps it. A bin outside
its package is refused, and so is a package containing a symbolic link, naming
it.

The driver changes one thing in that report before it derives the layout. Yarn's
linker puts a package at `node_modules/.store/<key>/package`, and `namePackages`
puts it at `node_modules/.store/<key>/node_modules/<name>`, beside the links to its
dependencies, as pnpm and rules_js do: tools such as `require-in-the-middle` read a
package's name from its path, as what follows the last `node_modules`. The link
Yarn writes from a package to itself has that place, so it is left out. A package
that depends on another under its own name, such as another version of itself, has
that one's link there, so it stays
at `<key>/package`. The lockfile alone decides which packages do, and there is no
option for it. The tree Yarn wrote during the fetch does not change.

The hook also holds each link to the one Yarn's resolved project gives. A
link that is missing, leads elsewhere, is not a link, or is not Yarn's fails
the install. Yarn does not publish where the `pnpm` linker puts links, so this
check encodes three conventions of the linker in 4.18.0. `verify_links =
False` turns it off, for a Yarn release that changes one of them.

The driver also walks Yarn's links from each direct dependency of the root and of each
workspace that is a store package: its link, the store package it points at,
the links beside that package, in its store directory's `node_modules`, and so on,
each store package once, so a cycle ends where it closes. Each such dependency is recorded with the store packages it reaches
and the `.bin` entries it was given, and each scope among them with its
dependencies. A link holding a character a Bazel target name cannot is
refused, naming it, because the dependency's target is named after its link;
so is a dependency name that is neither `name` nor `@scope/name`.

### Built from its tarball, or kept as an archive

The checksum `yarn.lock` records for a package is not the tarball's. It is the
SHA-512 of the zip Yarn makes from the tarball, after the key of the cache that
zip belongs in. Yarn makes the zip in a worker thread, whose whole program is one
file of the npm package `@yarnpkg/core`. The ruleset pins that package beside the
Yarn built from it, in a repository named `<distribution>_zip_worker`, and a
test holds the file to the one inside `yarn.js`.

Each package Yarn fetches is made from its pinned tarball by a build action,
with that program. `unpack.js` makes the zip at the compression level the
checksum's key names, requires the checksum to match, and writes the package from
the very bytes it hashed. For an install that archives are made of it keeps the
zip too, which is the package's file in Yarn's cache. The checksum is the one the driver recorded from
`yarn.lock`, or the one Yarn worked out where `yarn.lock` should have had one.
A package that only some platforms use may have none. For it the action
requires the tarball to be whole: it follows Yarn's own tar reader from entry
to entry to the end of the archive, because Yarn's program reports success for a
tarball it cannot read. What holds such a package otherwise is the integrity
Bazel checked when it downloaded the tarball. A package that has no checksum and
that Yarn does not say is for some platforms only is refused.

A package containing a link is refused, and so is one holding two names that
differ only by case or Unicode normalisation, on every file system, since one that
folds them would hold only one. Such a file can be deleted with a patch.

The driver keeps an archive of Yarn's tree for two kinds of package only: a
patched one, whose zip it holds to `yarn.lock` itself, because Yarn does not
check one that only some platforms use, and one for a platform the install does not
declare, which Yarn lays out only in name. The tarball of a package is that of
its locator without the virtual part a peer-dependency instance adds.
`layout.json`, version 6, records each package's source and checksum, the links,
the `.bin` entries, each direct dependency's reach and each scope, the
workspaces each workspace reaches, the architecture set and the Yarn and Node.js
versions.

### How long an install took

A successful install prints one line,
`yarn.install(name = "npm") downloaded … of … packages, and took …`, with
the time of each phase and of each step Yarn times. It starts once the tarballs
are fetched. The rule deletes the file it reads this from, so that no file of the
repository differs from one install to the next.

### When an install is reused

A successful install is marked reproducible, so Bazel keeps it in its
repository contents cache and reuses it in another output base, or for a
checkout at another path, without running Yarn. That holds because the
repository names no path of the output base or the project: what it needs is
copied in, not linked, and the driver replaces paths in its messages.

The contents still depend on the host, so the host is an attribute of the
repository and part of the cache's key: the system, the CPU, on Linux the
libc, and whether the file system tells names apart by case. The driver checks
that attribute against the host it runs on. If they differ, or if a Linux
host's libc is unknown while the install leaves libc to the host, the install
works but is not marked reproducible. A failed install is never kept.

## Step 4 — unpacking into artifacts

The generated `BUILD.bazel` instantiates `yarn_packages`, for the packages built
from their tarballs, and `yarn_node_modules`, which takes them. Between them they
declare one directory artifact per package and one symlink artifact per link and
per `.bin` entry. A package built from its tarball is filled by a `YarnExtract`
action, which runs `unpack.js` to make Yarn's zip of the pinned tarball, hold it
to the checksum and write the package, failing and naming the package and both
checksums if they differ. With `production_cache = True` it has the zip for a
second output, and the original of a patched package, which an archive takes but
no tree holds, has a `YarnZip` action that makes its zip alone. So has a package for none of
`supported_architectures` that an archive may need. One rule makes
all, so building the tree downloads those tarballs too, and a remote cache
holds each zip beside its tree.
Both run on the exec Node.js toolchain and support path mapping. The
check is in the action rather than in a validation action because Bazel does
not run validation actions for a target used as a tool. An archived package is
filled by a `YarnUnpack` action running the archive program on the exec
Node.js toolchain. Each package is cached on its own, and using the tree needs
no network. The archive an action reads is named after the package's
directory in Yarn's store, so installing another package does not run it again,
unless Yarn gives the package another directory for it.

The unpacker refuses an archive whose entries are not relative, repeat a path,
or would collide on a case-folding filesystem, and writes into an empty
directory only.

When the install is refused, whatever the reason, its fetch fails (`refuse` in
`stage.bzl`), so each of its labels gives the reason and none is reported as a
missing target. Bazel gives that message again for each target that needs the
install, so it is short: the first line of the first refusal and of at most two
more, a long one cut in its middle, how many there are besides, and the pin
target's command once. A pin file that does not match `yarn.lock` is one refusal,
naming three packages with their locked and pinned versions and counting the
rest. Bazel deletes a failed fetch's directory, so what the message leaves out,
such as the rest of Yarn's output, is printed once in the same command, as a
`DEBUG` line, which `--ui_event_filters` can hide. The driver runs Yarn's
installs with `--json`, where Yarn gives each message its type, and takes the
last error as the reason; it shows the messages as Yarn prints them without. A
production focus prints its errors alone with `--json`, so it runs without, and
again with it only once it failed. A
refusal found once Yarn installs repeats that install in each command until it is
mended. The pin target is in another repository and stays available, and
targets that do not need the install are built. `yarn_install_error` stands in
only for `:production_inputs` of an install without `production_cache`, and says
to set it.

`node_modules.bzl` is private to `parkrevil_rules_yarn`'s own repository, yet a
generated repository has to load it. Each install repository holds a copy
of it at its root and loads it from its own root package, which Bazel's load
visibility allows and a consumer's package does not. Because the file is
loaded from there, a relative label in it would name the install repository,
so it and the `BUILD.bazel` the repository rule writes reach the ruleset's own
files by the module's name, `@parkrevil_rules_yarn` — the name the module sees
itself by, which repositories its extension generates also see.

### A target per direct dependency

`yarn_node_modules` is also given each direct dependency's store packages and
`.bin` entries and each scope's dependencies, and returns, in a provider
private to `node_modules.bzl`, one part per dependency: a depset of its link,
its `.bin` entries and, for each store package it reaches, that package's
directory and the links in its own `node_modules` — one depset per store
package, shared by every part that reaches it — and one per scope, the union
of its dependencies' parts. The generated `BUILD` file declares a
`yarn_node_modules_part` target for each, named after the dependency's link or
the scope's directory, as `rules_js` names its `node_modules/<package>` and
`node_modules/@<scope>` targets: `:node_modules/react`, `:node_modules/@babel`,
`:packages/app/node_modules/react`. Since one rule declares every artifact,
packages that depend on each other are artifacts of one target, not targets
depending on each other, so a cycle needs none of the extra targets `rules_js`
uses to break one. Bazel runs only the actions of the files requested, so
building a dependency's target extracts or unpacks only the packages it
reaches. A dependency on another workspace or a `link:` directory gets no
target of its own; it is reached through a workspace's target.

### A target per workspace

With `sources`, a target holding the project's own files, the install also
gives `:<workspace>/workspace` and, for the root, `:workspace`. The project's
files are copied beside the installed tree, one action per workspace, and the
links Yarn writes to workspaces and `link:` directories are created. The list
each action reads is named after its workspace, so adding another workspace does
not run it again.

A workspace's target holds its own files, its installed packages, and the part
of every workspace it reaches. The ruleset's plugin works out what each reaches
from the project as Yarn resolved it, by following dependencies. The root and
each workspace enclosing a reached one count, because Node.js looks for packages
by walking up. So does a workspace whose `workspaces` declares a reached one,
because without it Yarn would not have that one in the project. Two workspaces
that depend on each other each hold the other.

With `sources` the plugin also writes a lockfile for the script runs of each
workspace, at `_rules_yarn/lockfiles/<workspace>/yarn.lock` in the install
repository, and the root's at `_rules_yarn/lockfiles/yarn.lock`. It has Yarn's
own `Project.generateLockfile` write each entry once for all of them, and joins
the entries each workspace reaches; a test holds each file to the one Yarn
writes in one go. A
script's run takes that file unless it has every workspace; see [What a run
reaches](launcher-execution.md#what-a-run-reaches).

The targets are `manual`, so an install without `sources` still builds with
`...`; building one without `sources` fails and names the attribute. Analysis
also fails for a source outside the project, under `node_modules` or `.yarn`,
at a reserved name, or named `yarn.lock`, and for two sources at one path.

These targets are what `yarn_run` and `yarn_run_test` run package scripts
over, and `yarn_declarations` compiles with their installed packages; see [Launcher and execution model](launcher-execution.md).

## Project plugins

A project's `.yarnrc.yml` may list Yarn plugins. The install loads none by
default: a listed plugin fails the install, naming the attribute that would
enable it. `local_plugins` admits plugins whose file is in the project, and
`external_plugins` those Yarn would download, from a file pinned by SHA-256.
Files the plugins read are named in `plugin_inputs`. They see each
`package.json` whole unless `project_manifests` is set; see [What installs
again](#what-installs-again).

A plugin may ask the network for something while Yarn resolves, as
Backstage's published plugin does for its release manifest. The pin target records those
requests, under the install's own settings and environment, then resolves
again with only the recorded answers. If the install would refuse any of the
listed plugins, the pin target runs none of them, records no requests and says
so. The answers are pinned by URL and
SHA-256, and Bazel fetches them. During the install the ruleset's plugin
answers a request only from those files; any other fails the install, even when
the plugin that made it recovers. An answer the second resolution did not ask
for is pinned as optional: Bazel failing to fetch it does not fail the
install unless something requests it.

Enabling a plugin means trusting its code. The gate covers only requests made
through Yarn's `httpUtils`. A plugin that opens its own connection is not
stopped, because Bazel does not sandbox repository rules. The pin target also
loads the admitted plugins when it asks the registry for tarballs, and there
they run with the developer's environment and credentials and without the gate.

## Production closures

`production` names workspaces by directory. For each, the install runs the
selected Yarn's own `workspaces focus <workspace> --production` on a fresh
copy of the staged project, with the install's settings, cache and loopback
registry and the `node-modules` linker. `:<workspace>/production` then carries
`YarnProductionInfo`: every location Yarn installed a package at, the links it
wrote, the directories those lead to, and which files are executable.

The focus runs no install script. Yarn's `enableScripts: false` does not stop a
workspace's own `preinstall`, `install` and `postinstall`, nor a package's that
the root's `dependenciesMeta` marks `built: true`, and `workspaces focus` has no
`--mode=skip-build`. So `scripts.js` takes both out of the copy's manifests
before Yarn runs; the project's own files are not changed.

Nothing is copied. Each location is matched to the install's own artifact of
that package, and the files must be the same, byte for byte, apart from the
execute bit Yarn gives `.bin` targets. A package has one target however many
locations use it, `:store/<name>@<version>-<hash>`, whose hash comes from the
locator without its virtual part. `production.bzl` gives the same data while
`BUILD` files load.

The install refuses `production` when:

- `supported_architectures` does not name `os`, `cpu` and `libc`;
- an entry is not a workspace, is given twice, or has a `package.json` without
  a `name`;
- `.yarnrc.yml` sets a `node-modules` linker setting, or any manifest sets
  `installConfig`;
- a workspace in the closure declares `bin`;
- a package named in `build` is in the closure;
- a package in the closure ships files in its own `node_modules`, which Yarn's
  linker empties;
- the focus asks the registry for something the install did not fetch, as when
  a dev dependency gives the same package another range.

These fail the fetch, as every refusal does, so each label of the install gives
the reason, and so does loading `production.bzl`.

## Offline production archives

`yarn_production_archive` gives one `.tar.gz` of the `node_modules`
directories instead. It is a rule, so the focus runs in a build action, and
one install serves several platforms, workspace sets and manifests. The
install needs `production_cache = True`, which keeps what an archive is made of and gives
`:production_inputs`; without it, that target fails, naming the attribute. The
Yarn that made the install makes the archive. With it the install requires `supported_architectures`
to name `os`, `cpu` and `libc`, and refuses a `node-modules` linker setting in
`.yarnrc.yml`.

The operating system and CPU come from the target platform; `libc` must be
named for Linux, because no `@platforms` constraint says it, and is refused
elsewhere. The action takes the packages that the archive's workspaces need
on that platform, those of development dependencies only with
`production = False`, and those Yarn reads whatever the platform. The install's
plugin reports which package needs which file, from the project as Yarn
resolved it, and which dependencies are optional.

A package of another platform is taken when a workspace the archive keeps
reaches it by no optional dependency. The install may have seen it as optional
everywhere, because a development dependency hid the required one. Where
`manifests` replaces a manifest, the dependencies of its workspace count as not
optional, because the replacement may leave out the entry that made them so. An
archive may so take a file Yarn does not read, which costs a transfer; a missing
one would fail the build.

Yarn fetches no file of a package that it takes for optional and that is for none
of `supported_architectures`. The plugin names the file of such a one all the same
when a workspace reaches it by no surely optional dependency. A workspace's own is
not surely one where it has the same package by that name without the optional
entry, unless `dependenciesMeta` marks the name as optional. The file of a package
of the registry is made from its pinned tarball; a patched one's, Yarn makes
during the install. If the patch does not apply, the install succeeds and records
Yarn's reason, and an archive that needs the package fails with that reason. Any
other error as Yarn makes the file fails the install.

The action takes files of Yarn's cache and makes none. They are the zips that
extraction checked its packages with, so an archive of an installed tree's
platform and configuration extracts nothing again; of a patched package it is the
one Yarn made during the install. It depends on `yarn_packages` alone, not on the
tree. It copies the files into its temporary directory first, because Yarn opens
a file of its cache two or three times and a remote worker may fetch it each
time. It holds each to the checksum `yarn.lock` records as it copies it, and the
first that differs fails the archive before Yarn starts. It reads eight at a
time (`_READERS`), since most of the time goes in waiting where a worker
fetches an input only when it is read. It asks to be kept from the network. It runs no
install script, a workspace's own included: it edits the manifests of its copy
as a closure's focus does. It lays the dependencies out in its temporary
directory, where a remote worker's limit on an action's files may still apply,
and writes nothing to the output tree but the archive, with no hard link in it. It holds every resolution to `yarn.lock` and each
cached package to its checksum there. `yarn.lock` has no checksum for a package that
only some platforms use; what holds those is the integrity Bazel checks each
tarball against when it downloads it. Entries are written without times or owners, so equal
inputs give equal bytes.

`manifests` replaces a workspace's `package.json` with one that may only leave
dependencies out. Only the fields an install reads, and those in
`manifest_fields`, are compared: an action of its own, `YarnProjectManifest`,
projects the given file first, so an edit of any other field makes no archive
again. Where the install reads the workspace's `package.json` whole, the given
file is used whole, and a difference in any field but a dependency left out
fails the build.

A development dependency hides a dependency of the same name from the install.
If Yarn or the install refuses the hidden one, the install succeeds and records
why. An archive whose workspaces need it fails when Bazel analyses it, with the
reason, unless `manifests` replaces a manifest that may leave it out. Any other
error a plugin throws for it fails the install, as does a package that should
have a file in Yarn's cache and has none.

A closure suits a rule that places each package itself, such as one image
layer per package. An archive is one file, rewritten whole when a dependency
changes.

## The hoisted layout

`hoisted = True` gives `:hoisted`, the whole project as Yarn's `node-modules`
linker lays it out, dev dependencies included. It is for tools that need a
hoisted tree. Like a production closure it is data over the install's own
artifacts, carried in `YarnHoistedInfo`, and each package is compared with
Yarn's tree the same way; the consumer places the packages. A `listing` output
group names each location with a digest of its contents, so two hosts' layouts
can be compared.

The layout is for one platform. `supported_architectures` must name exactly
one `os`, `cpu` and `libc`, none of them `current`. It is refused together
with `build`, with a `node-modules` linker setting in `.yarnrc.yml` or an
`installConfig` in any manifest, and when a workspace declares `bin`.

## Native modules

No dependency's build script runs during an install. On Linux, `build` names
packages whose native module Bazel builds instead. Each installed version is
built by its own locked node-gyp, `rebuild --release`, in a `YarnNodeGyp`
action. GNU make, Python, the C/C++ toolchain and the Node.js headers come from
Bazel, and the built package replaces the unbuilt one in every target that
holds it. The Makefiles still run the host's shell and coreutils from
`/usr/bin` and `/bin`.

Which build a package has is Yarn's decision, reported by the plugin. The
package is refused when Yarn would run more than node-gyp: a `preinstall` or
`postinstall` script, or an `install` script other than `node-gyp rebuild` or
`prebuild-install || node-gyp rebuild`. It is also refused without a
`binding.gyp` or a locked node-gyp, or when it does not support every
architecture the install names. The install reports these refusals, so they
stop every target of it.

node-gyp builds for the operating system and CPU of the Node.js that runs it,
so its action runs only on an execution platform of the target's own: Linux,
on x86_64 or aarch64. Neither the Node.js nor the C/C++ toolchain type says
that the two platforms are the same. The toolchain type `//yarn/native:toolchain_type`
does, and the ruleset's `MODULE.bazel` registers two toolchains of it, so a
consumer registers none. Bazel passes over other execution platforms registered
before a suitable one. That rests on how Bazel ranks execution platforms: by how
many of the action's optional toolchains each has. Bazel's documentation does
not promise it, so a test checks it on 9.2.0 and on 8.3.0. `build.js` checks the system and CPU again before it
runs node-gyp, because an execution strategy could still run the action
elsewhere.

A package that cannot be built fails in an action of its own,
`YarnRefuseNativeBuild`, and not in analysis. That is so when no execution
platform of the target's CPU is registered, and when that platform has no C/C++
or Python toolchain. The message names the package, the target platform and
which toolchains are missing or needed. When Bazel takes a platform that is not the target's own,
the message asks for a Linux platform of that CPU with glibc and with C/C++ and Python
toolchains. That covers a Linux platform without Python registered after a macOS
one that has it. When Bazel takes the target's own platform, the message names
the toolchain that is missing. One target has every package
of the install, so a failed analysis would stop work that needs no native
module. This way each target that holds such a package fails when it is built,
and the others build.

For a platform other than Linux on x86_64 or aarch64, Bazel skips each target
that reaches such a package, and whatever depends on it. The generated
`BUILD.bazel` gives those targets a `target_compatible_with`: a direct
dependency's, a scope's, a workspace's and `:node_modules`. The tree itself is an
internal target without one, so the parts that reach no native package still
build. A workspace's target also holds what the root depends on, so a native
package of the root's has every workspace skipped. The target platform decides, so
a build started on macOS that names no other `--platforms` skips them too, even
with Linux executors. Production closures and the
hoisted layout need no mark, because the install refuses such a package there.

For this the action's exec group takes the platform, C/C++ and Python
toolchains as optional. One kind of fault still fails the analysis of every
target of the install: the toolchains are found, but node-gyp cannot use one of
them. The Node.js one gives only a host path, the Python one has no interpreter
file, or the C/C++ one names no tool for an action node-gyp needs or sets one
environment variable differently for two of them.

GNU make is part of the ruleset's own toolchain. `MODULE.bazel` pins conda-forge's
build of 4.4.1 for each of the two CPUs by its SHA-256, and Bazel fetches it only
for a build that takes it, so nothing builds make from source. A consumer registers
a `yarn_native_build_toolchain` to give another make. The toolchain's make is also the
first on `PATH`.

That pinned make needs glibc, which no constraint of `@platforms` names. The
constraint `//yarn/native:musl` on an execution platform keeps the make from it, and a
package that needs building is then refused unless a toolchain is registered for that
platform. A platform that names no C library counts as one with glibc. On one of musl
that does not say so, `build.sh`, which starts Node.js for the build, and `build.js`,
which tries the pinned make first, each fail naming musl as the likely cause and that
constraint. Where a consumer's own make does not run, `build.js` says that it is the
registered toolchain's and names no cause. The constraint has no say over the Node.js, Python and C/C++ toolchains, which such a
platform needs for musl too: where every execution platform has musl and Node.js needs
glibc, the first action that unpacks a package fails with the system's own message, in
any install. No native module has been built on musl with these rules.

An install that names nothing uses a rule without the C/C++ and Python
toolchains, so it resolves none.

## What a consumer reads

`@<name>//:node_modules` carries `YarnNodeModulesInfo`, defined in the public
`//yarn:providers.bzl` so its identity does not depend on a private file. It
holds the layout version, every artifact, the execution path of the tree's
`node_modules` directory — taken from a declared artifact's path, since the
artifacts live under the output directory — the workspace links, the
architecture set, and the Yarn and Node.js versions. A test in `e2e/install`
runs an action that finds a package through that path.

A dependency's or scope's target carries the same provider for its part:
`files` holds only that part, and `root` is the `node_modules` directory its
link or scope is in — a workspace's for a workspace's dependency — so the same
consumer, taking `files` as inputs and resolving from `root`, works on every
target; the layout version is the install's, 2. Another `e2e/install` test resolves
`packages/lib`'s `is-number` that way. A workspace's target carries it too,
with that workspace's `node_modules` as `root`.

## What is refused, and what is not claimed

Refused, each with its reason: resolution through `git:`, `exec:`, `file:`,
`portal:` or a tarball URL; `link:` to a directory outside the project, under
`node_modules` or `.yarn`, or to the workspace that declares it or one above
it; registries whose tarballs are
not at the conventional path; packages containing symbolic links; Yarn 1
lockfiles; a carried setting, other than a limit on Yarn's work, that depends
on the environment; a project plugin
no attribute enables.
No dependency build script runs, whatever `dependenciesMeta`
says: `skip-build` returns before the build step, and a production focus, which
has no such mode, runs with scripts off on manifests without `built: true`.
Only `build` has a
native module built.

Limits of the approach: making Yarn's zip of a package costs more than
extracting its tarball. For a project of 3,030 packages, on a 16-core machine
with the tarballs in the repository cache, fetching the install took 14.2 s
where it took 152.2 s before stand-ins, and downloaded 12 packages; building every
package once took 44.8 s rather than 26.9 s. A package holding two names that
differ only by case or Unicode normalisation has to be patched to be installed.
A dependency's target cuts what is extracted, staged and hashed, not what is
fetched: analysing it analyses `:node_modules`, which names every pinned
tarball, so every tarball is downloaded. On the 717-entry
project, building `:node_modules/react` wrote 3 store packages (339 KB) in
0.36 s, against 732 (425 MB) in 2.54 s for `:node_modules`; the generated
`BUILD` file grew from 403 KB to 476 KB, and analysis time did not change.
These figures were recorded when each part was built, and have not been
measured again.
Installation runs on Linux, macOS and Windows, x86-64 and ARM64. No test in the
repository uses a remote executor; the README records one run of one, from Windows
and from Linux, in which each action had the same digest from both.

### On Windows

With `supported_architectures` naming the platforms, an install made on Windows
is the one Linux and macOS make. CI installs `tests/host_parity` on Linux,
macOS and both Windows architectures and compares the install's files, and the
commands and inputs of its actions for Linux. Windows differs in ways the driver
has to make up for:

- Its files have no execute bits. For an archived package they come from Yarn's
  zip on every host. For the production and hoisted layouts they do on Windows,
  where the targets of Yarn's `.bin` entries are executable too.
- A link to a directory is another thing than a link to a file, and the target
  may not exist when Bazel writes the link. The rule says which it is through
  `target_type` of `actions.symlink`, which Bazel has from 8.6.0. On an older
  Bazel, a build on Windows is refused.
- `\` separates directories, and `:` follows a drive or names a file's stream,
  so a package holding a file with either in its name is refused there.

The programs of `yarn_production_archive` and `yarn_declarations` need Linux or
macOS. Both rules ask for a toolchain that `rules_yarn` registers for those two
alone, so Bazel sends their actions to such an executor, though one of Windows is
registered first, and fails analysis with the reason where there is none.
