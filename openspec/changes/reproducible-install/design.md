## Context

The install repository (`yarn.install`, `yarn/private/install/repository.bzl`) runs the pinned Yarn on Node.js against a loopback registry serving tarballs from the repository cache, and writes the install, its layout, `production.json`/`production.bzl` and a `BUILD` file. It does not return `repo_metadata`, so Bazel's repository contents cache never keeps it, and every new output base runs Yarn again: plan, install and one focus per production entry. The comment above the rule's return (`repository.bzl`, near line 356) gives the reasons: host platform packages, Node.js, and absolute paths into the output base.

Rj's constraint for the fork: everything must be cheap when nothing has changed. The decided direction is that Yarn stays at fetch time and the install repository becomes reproducible, so the contents cache reuses it across output bases. The alternative, laying out at pin time, is rejected: it amounts to a CI step that can be forgotten.

The baseline to beat, from runs on Oja's Backstage project:

- a plain `yarn workspaces focus backend --production` took 1 min 22 s, 1 min 6 s of it linking;
- the fork's pin for Backstage ran for more than 15 minutes against registry.npmjs.org without finishing (stopped; it is not part of a fetch, but it bounds what a lockfile bump costs today).

## Evidence

All runs on macOS (Darwin 27.2.0, arm64), bazelisk with Bazel 9.2.0 unless stated; Bazel source read at the 8.3.0 and 9.2.0 tags. `lib/` below is `src/main/java/com/google/devtools/build/lib/`.

### Today's tree is not reproducible, only because of absolute paths

`e2e/install` copied to `/tmp/rp/A` and `/tmp/rp/B` (two project paths), each with `local_path_override` to this checkout, fetched with `--output_base=/tmp/rp/obA` and `/tmp/rp/obB` (`bazelisk query @npm//:node_modules`, 7.95 s cold, 4.77 s with the repository cache warm). A comparison script (byte for byte; links compared by target) found 12 differing entries, all absolute paths, and 48 occurrences of an output base or project root in the trees:

- `install_config.json`, `plan_config.json`, `pin_config.json`: absolute paths to the project, the output directory, Yarn, bsdtar, js-yaml, the pins, the yarnrc and tarballs;
- links into the output base: `node_modules.bzl`, `pin.cjs`, `yarn.js`;
- links into the project: `stage/*` (`.yarnrc.yml`, `package.json`, each workspace manifest, the patch, `yarn.lock`).

Everything else is byte-identical across both output bases and both project paths: `BUILD`, `layout.json`, `production.json`, `production.bzl`, the install state (Yarn's own paths are already replaced by the placeholder `/__rules_yarn_project__`), the extracted packages and `yarnrc_carried.yml`. So the install itself is deterministic for a fixed host; only the repository's bookkeeping is not.

### The contents cache reuses a reproducible rule across output bases and project paths

A toy rule (reads `Label("//:input.txt")`, runs `execute`, writes files, returns `repo_metadata(reproducible = True)`), counting its executions through a file outside Bazel. Sharing `--repository_cache`: first output base, project W1 → ran; second output base, W1 → not run; third output base, a copy of the project at another path → not run; input content changed → ran. Identical on 8.3.0 and 9.2.0, with `<repository_cache>/contents` created. A variant that also reads `repository_ctx.os.environ` names, `os.name`, `os.arch`, and watches and reads `@bazel_tools//tools/build_defs/repo:http.bzl` hit the same way on both versions.

### What the contents cache keys on, where it lives, and whether it is on

- **On by default, under the repository cache.** `--repo_contents_cache` defaults to `<--repository_cache>/contents` and `--repository_cache` to `<output_user_root>/cache/repos/v1`; an empty value disables it (`lib/bazel/repository/RepositoryOptions.java` @8.3.0 51-66, @9.2.0 55-70; `lib/bazel/BazelRepositoryModule.java` @8.3.0 139, 363-378, @9.2.0 127, 316-331; `RepoContentsCache.isEnabled` @8.3.0 91-93). 9.2.0 refuses an output base inside the cache. Garbage collection: `--repo_contents_cache_gc_max_age`, default 14 days, after 5 minutes idle.
- **Eligibility.** `repo_metadata(reproducible = True)` from the implementation (`StarlarkRepositoryContext.java` @8.3.0 608-649, @9.2.0 584-625) and not `local` (8.3.0: `RepositoryDelegatorFunction.java` 273-275; 9.2.0: `RepositoryFetchFunction.java` 316, 350). 9.2.0 additionally requires `replantSymlinksResult.safeForLocalCache()`: a link into the main repository or another external repository, or a relative link leaving the repository, makes the result ineligible (`RepositoryUtils.java` @9.2.0 116-213). Watching files does not exclude a rule. A forced fetch skips the lookup.
- **Storage.** The fetched directory is moved into `<contents>/<predeclared input hash>/<candidate>` and the output base gets a link to it; candidates are `N` with `N.recorded_inputs` (8.3.0) or a UUID (9.2.0).
- **Key, 8.3.0.** The predeclared input hash (`RepositoryDelegatorFunction.java` 789-797) is `RuleFormatter.serializeRule` (canonical repository name, rule class, the transitive digest of the defining `.bzl` files, the attributes), the marker version (7) and `starlarkSemantics.hashCode()`. It does not include the host's OS, architecture or environment.
- **Key, 9.2.0.** `DigestWriter.java` 170-210: the marker version, the semantics' stable fingerprint, the rule's `.bzl` label and name, the transitive `.bzl` digest, the repository name, the attributes as JSON, `os.name` and `os.arch` (190-194), the values of declared environment variables, and repository mappings recorded while loading.
- **Recorded inputs are re-validated on every reuse.** A candidate is used only if each input it recorded still has the recorded value (8.3.0 `RepositoryDelegatorFunction.java` 236-254, 724-787 and `RepoRecordedInput.isAnyValueOutdated` 122-143; 9.2.0 `RepositoryFetchFunction.java` 261-279, `DigestWriter.java` 104-130).
- **Main-repository files.** A watched or read main-repository file is recorded by repository-relative path and content digest (`StarlarkBaseExternalContext.java` @8.3.0 1541-1545, @9.2.0 1646-1650), so a checkout at another path with the same content hits, as the toy showed. A file in another repository is recorded as `@@<canonical>//<path>` with a digest; validating it fetches that repository.
- **Environment.** `getenv` is recorded; `repository_ctx.os.environ` is not (`StarlarkOS.java`). `os.name` and `os.arch` are not recorded inputs in either version; 9.2.0 keys them, 8.3.0 does not.
- **Remote.** 9.2.0 has a remote contents cache behind `--experimental_remote_repo_contents_cache` (`RemoteStartupOptions.java` @9.2.0 27-39), which also requires every link to resolve inside the repository. It is experimental and not used here; the design keeps the tree eligible for it anyway, since that is the same rule as the local cache's.

## Goals / Non-Goals

**Goals:**

- A fresh output base with the repository cache warm and the project unchanged does not run Yarn and builds any target of the install, `:packages/a/production` included, with every action a cache hit when the disk cache is shared.
- The install repository's tree is byte-identical across output bases and project paths, and holds no absolute path.
- Nothing host-dependent enters the tree unless it is in the key.

**Non-Goals:**

- Repository cache defaults for hosts and CI runners: manneskjur/oja#4339.
- Incremental pinning, a separate, later fork change. It is required, because bot lockfile bumps regenerate pins and today's pin of Backstage did not finish in 15 minutes: reuse keyed on each entry's lockfile checksum, so an unchanged entry costs no request, and fetching through whatever registry the project configures (the rack mirror, manneskjur/oja#4338). It is not designed here.
- The remote contents cache (experimental in 9.2.0).
- Moving Yarn out of the fetch (rejected; see Context).

## Decisions

### Reproducible only when the architectures are explicit

The install repository returns `repo_metadata(reproducible = True)` exactly when the install succeeded and `supported_architectures` names all three of `os`, `cpu` and `libc`, none containing `current`. Otherwise it returns nothing, as today.

Yarn fills a missing key with `current`, and `current` is the host's OS, CPU and (on Linux) libc. An install with an implicit architecture holds the host's optional packages, so its contents are host-dependent through a value no key covers on 8.3.0, and on 9.2.0 only partly (libc is not keyed). The two choices:

- **Refuse an implicit architecture.** Every install becomes reproducible, but every module using the fork, or upstream rules_yarn's interface, has to add `supported_architectures`; installs that exist only to run tools on the developer's host gain a declaration that says nothing.
- **Leave it non-reproducible there (chosen).** The default stays the host's, as upstream and the existing "Architectures" requirement say, and costs what it costs today. A project opts into the cache by stating its architectures, which a project building images for another platform must do anyway.

It matches production closures (production-closure, tasks.md 4.4), which already require all three keys for the same reason and allow `current` as a stated choice; the install's own reproducibility only adds that `current` is not a fixed value.

Upstream compatibility decides it: the attribute's meaning and default are unchanged, and nothing that fetches today fails. A failed install is not reproducible either, so a fixed failure (for example a registry outage) is not cached.

### The host is in the key

Explicit architectures make Yarn's selection host-independent, but the tree still depends on the host through the programs that produce it: the Node.js and bsdtar binaries are chosen by `repository_ctx.os` (`_host()`), and on 8.3.0 neither the OS nor the architecture is in the key. Their labels are recorded inputs, but a recorded `@@<node repo for darwin_arm64>//...` input validates on a Linux host too (by fetching that repository), so a Linux host could reuse a macOS tree.

The module extension passes the host to the install repository as an attribute, `host` (`<os>_<arch>` as `_host()` computes it today), and declares itself `os_dependent = True, arch_dependent = True`, so the extension's result and the repository's key change with the host on both Bazel versions. The repository rule fails if `host` disagrees with `repository_ctx.os`, so the attribute cannot lie. On 9.2.0 this duplicates `DigestWriter`'s own OS and architecture, which costs nothing.

Whether the trees from two hosts would be identical is not claimed (case-insensitive filesystems, below); keying the host avoids depending on it.

### Node.js and bsdtar by label, watched

The driver runs on the Node.js binary of the rules_nodejs toolchain repository the fork's module already uses (`@nodejs_<host>//:bin/nodejs/bin/node`), and extracts with the fork's bsdtar (`_BSDTAR[host]`). Both are resolved with `repository_ctx.path(Label(...))` and watched explicitly, so their digests are recorded inputs whatever the implicit-watch default; a different Node.js version (the root module's `node.toolchain`) is a different input and refetches. No `PATH` lookup is involved, and the environment Yarn runs with is built from scratch (`_run()` sets every inherited variable to `None`), so nothing from the environment reaches the tree; `repository_ctx.os.environ` is only read for its names and is not part of the contents. The audit of every `watch`, `getenv` and `os` use is task 1.2; the rule today makes no `getenv` call.

### No absolute path in the tree

Each item from the evidence, resolved:

- **Staged project files** (`stage/*`): copied (`repository_ctx.file(dest, repository_ctx.read(label))`) instead of linked. `read` records the input, so a change refetches as before. This also removes links into the main repository, which 9.2.0 treats as ineligible for the cache.
- **`node_modules.bzl`**: copied from the fork's label, read and watched, instead of linked into the fork's repository.
- **`yarn.js`, `pin.cjs`**: not placed in the repository. The generated `BUILD` file's pin target takes `pin.cjs`, `check.js`, `lockfile.js`, the Yarn bundle and the js-yaml package as labels in its runfiles, and `pin.cjs` finds them and its configuration through runfiles instead of `dirname(argv[1])`. Its configuration (`pin_config.json`) holds repository-relative paths and labels only.
- **`plan_config.json`, `install_config.json`, `plan.json`, the driver's errors file**: written for the run and deleted before the rule returns; the reserved-name list is computed after the deletion.
- **Error text**: on a failed install the driver replaces the working directory, the output base and the project root in Yarn's output with fixed placeholders before writing the error `BUILD` file. A failed install is not reproducible, so this is for stable messages, not for the cache.

A test proves the result (Tests).

### Failure modes

- A contents cache disabled (`--repo_contents_cache=`) or a forced fetch: today's behaviour.
- A recorded input changed: the candidate is rejected and the repository fetched again, as with any recorded input; the "Refetch on change" requirement is unchanged.
- A tree from an older version of the fork: the transitive `.bzl` digest is in the key, so a new fork version never reuses an old tree.

## Tests

- `install_reproducible_test.sh`: one project at two paths, fetched in two output bases each with `--repo_contents_cache=` (so both fetches run); the two trees must be byte-identical (links compared by target), and a scan of every file's bytes and every link target for each output base, project root and `/tmp`/`$HOME` prefix must find nothing. Red on today's code: the spike found 12 differing entries and 48 absolute paths.
- The same test, cache on: a fresh output base sharing the repository cache does not run Yarn (the driver appends to a counter file outside Bazel given by a test-only environment variable that is not passed to Yarn, or the test counts the `contents` candidates), and `bazelisk build @npm//:packages/a/production` with a shared `--disk_cache` reports every action as a disk cache hit.
- Implicit architectures: no `contents` candidate is written, and a second output base runs Yarn.
- Host attribute mismatch: refused.

## Acceptance measurement

Wall time of `bazelisk build @npm//:packages/a/production` (e2e) and of the Backstage backend's production target, each in four cases, recorded in this file:

1. cold: empty repository cache, contents cache, disk cache and output base;
2. a fresh output base with a warm repository cache and the contents cache disabled (today's best case: Yarn runs);
3. a fresh output base with a warm contents cache and disk cache (the goal: no Yarn, no actions executed);
4. an unchanged rebuild in the same output base.

Backstage waits on manneskjur/oja#4338 (the registry the fetch reads through). Baseline for case 2 on e2e: 4.77 s (spike above).

## Risks / Trade-offs

- **Case-insensitive filesystems.** Yarn extracts on the host's filesystem; a package shipping `README` and `readme` extracts differently on APFS (case-insensitive by default) and ext4. Keying the host separates macOS from Linux trees, but two macOS hosts with differently configured volumes would share a key. Accepted: the trees are still each host's correct install; noted as an open question for the consumer.
- **libc.** `getLibc()` reads `/usr/bin/ldd` when libc is `current`; an install with `current` is not reproducible, so it does not reach the cache.
- **The 8.3.0 semantics hash.** `starlarkSemantics.hashCode()` is in 8.3.0's key; the toy showed hits across separate servers on one host, but stability across Bazel builds is not established. A miss costs a refetch, not a wrong tree.
- **Cache size.** Each distinct install keeps a full tree under the repository cache until 14 days unused. Accepted; defaults are manneskjur/oja#4339.

## Open Questions

- The 9.2.0 line where implicit watching of `repository_ctx.path(label)` is decided was not located; the design watches explicitly so it does not depend on it.
- That the canonical repository name is in 8.3.0's key comes from `serializeRule`; a run with two module names for one install would confirm it.
