## Context

The install repository (`yarn.install`, `yarn/private/install/repository.bzl`) runs the pinned Yarn on Node.js against a loopback registry serving tarballs from the repository cache, and writes the install, its layout, `production.json`/`production.bzl` and a `BUILD` file. It does not return `repo_metadata`, so Bazel's repository contents cache never keeps it, and every new output base runs Yarn again: plan, install and one focus per production entry. The comment above the rule's return (`repository.bzl`, near line 356) gives the reasons: host platform packages, Node.js, and absolute paths into the output base.

The repository owner's constraint: everything must be cheap when nothing has changed. The decided direction is that Yarn stays at fetch time and the install repository becomes reproducible, so the contents cache reuses it across output bases. The alternative, laying out at pin time, is rejected: it amounts to a CI step that can be forgotten.

The baseline to beat, from runs on a consumer's 46-workspace project:

- a plain `yarn workspaces focus backend --production` took 1 min 22 s, 1 min 6 s of it linking;
- the pin target for it ran for more than 15 minutes against registry.npmjs.org without finishing (stopped; it is not part of a fetch, but it bounds what a lockfile bump costs today).

## Evidence

All runs on macOS (Darwin 27.2.0, arm64), bazelisk with Bazel 9.2.0 unless stated; Bazel source read at the 8.3.0 and 9.2.0 tags. `lib/` below is `src/main/java/com/google/devtools/build/lib/`.

### Today's tree is not reproducible, only because of absolute paths

`e2e/install` copied to `/tmp/rp/A` and `/tmp/rp/B` (two project paths), each with `local_path_override` to this checkout, fetched with `--output_base=/tmp/rp/obA` and `/tmp/rp/obB` (`bazelisk query @npm//:node_modules`, 7.95 s cold, 4.77 s with the repository cache warm; these time a query, which fetches but builds nothing, and are not the acceptance baseline, which is re-taken as the build measured). A comparison script (byte for byte; links compared by target) found 12 differing entries, all absolute paths, and 48 occurrences of an output base or project root in the trees:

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
- **Implicit watching.** `repository_ctx.path(label)` watches nothing by default in either version: `getPathFromLabel` watches only when `--incompatible_no_implicit_watch_label` is false, and it defaults to true (`StarlarkBaseExternalContext.java` @8.3.0 2261-2273 with `BuildLanguageOptions.java` @8.3.0 303; @9.2.0 2354-2378 with 290; found by the plan's reviewer). Every file whose content reaches the tree is therefore watched or read explicitly.
- **Absolute links.** 9.2.0's link check treats an absolute link to a path outside every Bazel root as safe for the local cache (`RepositoryUtils.java` @9.2.0 116-213), so neither version enforces "no absolute path"; only this change's test does.
- **Remote.** 9.2.0 has a remote contents cache behind `--experimental_remote_repo_contents_cache` (`RemoteStartupOptions.java` @9.2.0 27-39), which also requires every link to resolve inside the repository. It is experimental and not used here; the design keeps the tree eligible for it anyway, since that is the same rule as the local cache's.

## Goals / Non-Goals

**Goals:**

- A fresh output base sharing the repository cache and disk cache of an earlier build of the same project, unchanged, does not run Yarn, and building any target of the install, `:packages/app/production` included, has every spawn a disk-cache hit.
- The install repository's tree is byte-identical across output bases and project paths, and holds no absolute path.
- Nothing host-dependent enters the tree unless it is in the key, so that every successful install can be reproducible, `current` included.

**Non-Goals:**

- Repository cache defaults for hosts and CI runners, which are the consumer's.
- Incremental pinning, a separate, later fork change. It is required, because bot lockfile bumps regenerate pins and today's pin of the consumer's project did not finish in 15 minutes: reuse keyed on each entry's lockfile checksum, so an unchanged entry costs no request, and fetching through whatever registry the project configures (such as a mirror). It is not designed here.
- The remote contents cache (experimental in 9.2.0).
- Moving Yarn out of the fetch (rejected; see Context).

## Decisions

### The host is in the key, so `current` is reproducible

The module extension passes each install repository a `host` attribute: `<os>_<cpu>` as `_host()` computes it today (`darwin_arm64`, `linux_amd64`, …), on Linux a libc suffix, `_glibc` or `_musl`, and last `_cs` or `_ci`, whether the output base's file system tells names apart by case (the extension writes a file in its own working directory, in the same output base, and looks it up by another case; the driver probes the repository's directory the same way). Case sensitivity decides whether packages whose paths differ only by case can sit side by side, so a case-insensitive and a case-sensitive volume, on one macOS host, must not share a key. The repository returns `repo_metadata(reproducible = True)` whenever the install succeeds, `host` is the host the install ran on, and `host` covers everything `current` can resolve to: always on macOS, where Yarn's host libc is null; on Linux whenever the libc suffix is known.

Why the attribute: on 8.3.0 the predeclared input hash has no OS or architecture, and a recorded input for one host's Node.js (`@@<nodejs repo for darwin_arm64>//…`) validates on another host by fetching that repository, so without it a Linux host could reuse a macOS tree. On 9.2.0 `DigestWriter` keys `os.name` and `os.arch` but not libc. An attribute is in the key on both versions. With the host keyed, an install that leaves architectures to `current` — the default, e2e's own `production` example, and every install that only runs tools on the developer's machine — is as well keyed as an explicit one, so nothing about the attribute's meaning or default changes, upstream compatibility included, and every successful install is cached. A failed install is not reproducible, so a fixed failure (a registry outage, say) is not cached.

The libc suffix comes from the first step of Yarn's own `getLibc` (`nodeUtils.getLibc` in 4.18.0, mirrored by `getLibc()` in `driver.js`): the extension reads `/usr/bin/ldd` and looks for the same markers (`GLIBC`, `GNU libc`, `GNU C Library` → `glibc`; `musl` → `musl`). Yarn's second step, the shared objects in Node's process report, runs only when the header decides nothing (`nodeUtils.ts` 28-67 at 4.18.0; its `YARN_*_OVERRIDE` variables apply only under `YARN_IS_TEST_ENV`), and cannot run in Starlark; when the header decides nothing, the suffix is `_unknown`, and the repository is then reproducible only if `supported_architectures` names `libc` without `current`.

The extension's result is not read afresh in every output base. A `reproducible = True` extension is kept in the output base's hidden lockfile and reused at every server start, with empty evaluation factors unless it declares itself OS- or architecture-dependent (8.3.0 `BazelLockFileModule.java` 174-185; 9.2.0 `SingleExtensionEvalFunction.java` 151-176), and the extension's read of `/usr/bin/ldd` is not a recorded input (`ModuleExtensionContext.java` 86). So the extension declares `os_dependent = True, arch_dependent = True`, which re-evaluates it on another OS or CPU; an output base reused after the host's libc changed can still hold a stale `host`.

Whether `host` tells the truth, and whether it covers what `current` resolves to, is decided by one pure function in the driver, `reproducibility({host, actual, architectures})`, where `actual` is computed from `process.platform`, `process.arch` and `getLibc()`. A stale or wrong `host` does not fail the fetch: the install is for the host it runs on, as always, and it is not reproducible, since a tree under a key that misnames its host must not be served from the cache; refusing would fail every fetch in such an output base until `clean --expunge`. With `_unknown`, the libc part is not compared. The driver writes the decision for the rule, which deletes the file after reading it. A pure JavaScript function is unit-testable on any host from `//tests/install`, which `repository.bzl` (visibility `//yarn/...`) is not.

### Node.js, bsdtar, js-yaml and the Yarn bundle, by label, watched

The driver runs on the Node.js of the rules_nodejs toolchain repository the fork's module uses (`@nodejs_<host>//:bin/nodejs/bin/node`) and extracts with the fork's bsdtar (`_BSDTAR[host]`). Since `path(label)` watches nothing (Evidence), each is watched explicitly, as are the programs (`_PROGRAMS`, already) and js-yaml's tree (already). The Yarn bundle, `attr.yarn` (`repository.bzl` 126), is not watched today; it is added, so that an `override_repo` of the distribution, which leaves every attribute the same, installs again. The environment Yarn runs with is built from scratch (`_run()` sets every inherited variable to `None`); `repository_ctx.os.environ` is read only for its names and reaches nothing in the tree; the rule calls no `getenv`.

On reuse, each of these recorded inputs is re-validated, which fetches its repository (`@nodejs_<host>`, `@bsd_tar_<host>`, `js_yaml`, the distribution) if the output base does not have it. That cost is part of the acceptance measurement.

### No absolute path in the tree

Each item from the evidence, resolved:

- **Staged project files** (`stage/*`): copied (`repository_ctx.file(dest, repository_ctx.read(label), executable = False)`) instead of linked. `read` records the input, so a change refetches as before, and the tree no longer links into the main repository, which 9.2.0 treats as ineligible for the cache.
- **`node_modules.bzl`**: copied from the fork's label, read (and so recorded), `executable = False`.
- **`pin.cjs`**: not placed in the repository. The generated pin target takes `pin.cjs`, `check.js`, `lockfile.js`, the Yarn bundle and js-yaml as labels in its runfiles, and `pin.cjs` finds them and its configuration through runfiles instead of `dirname(argv[1])`. `pin_config.json` holds repository-relative paths and labels only.
- **`yarn.js`**: not placed in the repository. Both of its consumers take the label instead: the pin target, above, and `yarn_project(yarn = "yarn.js")` (`repository.bzl` 295), which is given the distribution's label by its apparent name (`@<distribution>//:yarn.js`, from a new string attribute the extension sets to the tag's `distribution`), since repositories one extension generates see each other by those names; this is checked by a run before it is relied on, and if it does not hold, `str(attr.yarn)`, the canonical label, is used, which is the attribute's own value and so in the key.
- **`plan_config.json`, `install_config.json`, `plan.json`, the driver's errors file**: written for the run and deleted before the rule returns; the reserved-name list is computed after the deletion.
- **Error text**: on a failed install the driver replaces, in Yarn's output, each absolute path the repository rule gave it and the workspace's, and their real paths, with fixed placeholders; the rule passes the list (`paths`), and nothing is inferred from it. A failed install is not reproducible, so this is for stable messages, not the cache.
- **Temporary files**: `_run()` clears the environment, which would leave Node.js and Yarn to `/tmp`; it gives the driver a TMPDIR inside the repository, deleted after, the driver refuses to run without one there, and Yarn's is in its working directory.

### Failure modes

- Contents cache disabled (`--repo_contents_cache=`) or a forced fetch: today's behaviour.
- A recorded input changed: the candidate is rejected and the repository fetched again; "Refetch on change" is unchanged.
- A new version of the fork: `repository.bzl` loads no other `.bzl` file, so the transitive `.bzl` digest covers only `repository.bzl` itself; what forces a refetch when only JavaScript changes is the recorded inputs, the driver and every program it loads (`_PROGRAMS`, watched) and `node_modules.bzl` (read). `pin.cjs` and its modules are no longer in the tree: the generated pin target takes them by label, so a change reaches it through the build graph.

## Tests

The consumer's Bazel in `tests/integration/consumer.sh` (`b()`) runs with `--repo_contents_cache=` by default. Otherwise a shared contents cache would make existing tests vacuous: `touch_pins` would toggle between two cached trees, and `install_host_test.sh`'s guards (its lines 43-50) would be checked with Yarn never running. Only the new tests opt in, through a separate function.

- `install_reproducible_test.sh`:
  - one project at two paths, fetched in two output bases with the contents cache disabled: the trees are byte-identical, links compared by target;
  - every file's bytes and every link target scanned for the output bases, the output user root, the repository cache, Bazel's install base, the test's `$work`, the two project paths, and the real path of each (macOS `/var` is `/private/var`): none found. The output user root, repository cache and install base are the same for both output bases, so byte identity alone cannot catch them. Also scanned for, where a path starts (not after a name character, nor within a longer path or a label), so package sources and labels do not match by chance: `/tmp`, `/private/tmp`, `HOME` and its real path, `/home/<user>` and `/Users/<user>`. Not the user or host name, which are ordinary words: as root, the user name matched the root workspace's targets (`root`). The test first proves the scan finds a witness of each kind and passes near misses (implementation review, 2026-12-10);
  - red on today's code: the spike found 12 differing entries and 48 absolute paths;
  - with the contents cache on, a fresh output base sharing the repository cache: `external/<install repo>` is a link into `<repository cache>/contents`, and the number of candidate directories under `contents/<hash>/` is unchanged by the second fetch (8.3.0 keeps a directory `N` and a file `N.recorded_inputs` per candidate, 9.2.0 a directory per UUID, so directories are counted), so the second fetch ran nothing. This is checked structurally, with no counter: a test-only environment variable would be wiped by `_run()` or, read through `getenv`, become a recorded input of the shipped rule;
  - `bazelisk build @npm//:packages/app/production` there, with a shared `--disk_cache`: every spawn a disk-cache hit (internal file-write and symlink actions always run, and are not spawns);
  - a failed install, and on Linux a `_unknown` libc with `current`, write no candidate;
  - `host` is among the install repository's attributes (`bazel mod show_repo @npm`, which 8.3.0 has; `query --output=build` does not show a Bzlmod repository's definition), with the host's value. That is the "Another host" scenario's mechanism; a second host is not available to the test.
- `install_pin_file_test.sh`: the pin target run from a copy of its runfiles with links resolved and the copied `MANIFEST` removed writes the same pin file, so a file its programs load that `pin_program` lacks fails (implementation review, 2026-12-10).
- `//tests/install:driver_test`: `reproducibility` is true for the host's own value with any architectures on macOS and with a known libc on Linux; false, naming both, for another OS, CPU, libc or case sensitivity, and for a `host` without the case suffix; an unknown case sensitivity names no host; and false for `_unknown` with `libc` unset or `current`, true with it named.
- Both Bazel versions: the integration tests' Bazel is pinned per platform in `MODULE.bazel` (`bazel_binary_<platform>`, 9.2.0, the version in `.bazelversion`). A second set, `bazel_8_3_0_binary_<platform>`, pinned by the SHA-256 Bazel publishes beside each binary (`bazel-8.3.0-<platform>.sha256`), and an alias `//tests/integration:bazel_8`, let `install_reproducible_test` run under 8.3.0 as a second target. `bazel_binary_test.sh` compares the binary's version with `.bazelversion`; it is given the expected version as an argument instead, `.bazelversion`'s content for the 9.2.0 target (`$(rlocationpath //:.bazelversion)`, read by the test) and `8.3.0` for a second target over `:bazel_8`. 8.3.0 is the version where `host` is the only host part of the key.

## Acceptance measurement

Wall time of `bazelisk build @npm//:packages/app/production` in e2e/install (its install uses `current` for all three keys, so it is reproducible under this change), and of the consumer's backend's production target, each in four cases, recorded in this file:

1. cold: empty repository cache, contents cache, disk cache and output base;
2. a fresh output base with a warm repository cache and the contents cache disabled: Yarn runs (today's best case);
3. a fresh output base with a warm contents cache and disk cache: no Yarn, every spawn a disk-cache hit;
4. an unchanged rebuild in the same output base.

Case 3 is broken down into validating the recorded inputs (fetching `@nodejs_*`, `@bsd_tar_*`, `js_yaml` and the distribution from the repository cache), and the build. The baseline for case 2 is re-taken as this build on today's code; the spike's 4.77 s timed a query. The consumer's project waits on its registry mirror.

Measured 2026-12-10 on e2e/install (macOS 27.2 arm64, Bazel 9.2.0 through bazelisk), a copy of the module with `local_path_override` to the checkout measured, every case with its own output base under one output user root, one `--repository_cache` and one `--disk_cache`, all new for each run, `--lockfile_mode=off`, and every case with a `--profile`. Wall time of the client command, server start included. Three runs per arm, interleaved (before, after, before, …) so that both see the same load: another Bazel gate ran on the host, with a 5-minute load average from 30 falling to 8. Median, with the range:

| Case | Before (c593f07) | After (dd98024) |
| --- | --- | --- |
| 1. cold | 36.6 s (34.6–38.9) | 34.7 s (33.1–35.1) |
| 2. fresh output base, repository cache warm, contents cache off | 9.28 s (8.74–9.88) | 9.14 s (8.50–9.94) |
| 3. fresh output base, contents and disk caches warm | 5.80 s (5.20–6.42), Yarn runs | 2.61 s (2.58–2.63), no Yarn |
| 4. unchanged rebuild | 0.12 s (0.12–0.19) | 0.13 s (0.11–1.02) |

Every run built with 7 processes: cold, 6 sandboxed and 1 internal; otherwise 6 disk-cache hits and 1 internal; case 4, 1 internal.

- Cases 1 and 2: no difference beyond the spread; the ranges overlap. The first, single-run measurement's +15.5 s and +2.3 s did not recur, and were noise.
- What the change costs when Yarn runs: the install repository's fetch has one more segment between restarts, 57–59 ms in each of the six after runs (cases 1 and 2) and in none of the before runs. A run with the three new `watch` calls removed (Node.js, bsdtar, the Yarn bundle) had no such segment, so it is Bazel recording those files, one run against six. The profile has no events inside a fetch, so the segment is not broken down further. The fetch's two long segments, the plan and the install, overlap between arms: case 1, plan 1,012–1,024 ms before and 1,010–1,458 ms after, install 2,756–2,865 and 2,739–3,021; case 2, plan 830–894 and 834–859, install 2,795–3,427 and 2,777–3,129.
- Case 3, broken down from its profile: the fetch phase ("Evaluate target patterns") took 3,070–3,699 ms before and 446–489 ms after, and the build phase after it 1,147–1,606 ms and 1,161–1,195 ms. The install repository's fetch took 2,681–3,240 ms before (Yarn's install) and 67–70 ms after (reuse, with its recorded inputs validated).
- Case 4's 1.02 s after is one run; its profile's phases total 90 ms, so the second was spent outside the server, and the other two runs took 0.11 and 0.13 s.

The consumer's project, where the install is the 1 min 22 s focus plus the full install, is still to be measured.

## Risks / Trade-offs

- **Case-insensitive filesystems.** Yarn extracts on the host's filesystem; a package shipping `README` and `readme` extracts differently on APFS (case-insensitive by default) and ext4. `host` ends in `_cs` or `_ci`, probed in the output base by the extension and checked by the driver in the repository's directory, so differently configured volumes do not share a key (the implementation review, 2026-12-10). Where the repository is fetched on a volume other than the extension's, the driver's probe of the directory it installs in decides, and a mismatch is not kept.
- **libc not decided by the header.** A Linux host whose `/usr/bin/ldd` names neither libc is not reproducible under `current`; correct, and only slower.
- **The 8.3.0 semantics hash.** `starlarkSemantics.hashCode()` is in 8.3.0's key; the toy showed hits across separate servers on one host, but stability across Bazel builds is not established. A miss costs a refetch, not a wrong tree.
- **Cache size.** Each distinct install keeps a full tree under the repository cache until 14 days unused. Defaults are the consumer's.

## Open Questions

- That the canonical repository name is in 8.3.0's key comes from `serializeRule`; the two-module run in the test would confirm it if it is added.
