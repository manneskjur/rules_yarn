## Why

Everything must be cheap when nothing has changed. Today a fresh output base runs Yarn again for every install, even with every tarball in the repository cache: the install repository is not marked reproducible, so Bazel's repository contents cache never keeps it. Oja builds images in fresh output bases on shared machines and CI runners, where that costs a full Yarn install and production focus per build; on Backstage a plain `yarn workspaces focus backend --production` alone took 1 min 22 s. Bazel 8.3.0 and 9.2.0 both keep a reproducible repository's contents under the repository cache and reuse them in any output base, keyed on the rule, its attributes and the inputs it recorded (design.md, Evidence). The install repository can qualify once its contents depend only on what that key covers.

## What Changes

- The install repository returns `repo_metadata(reproducible = True)` when the install succeeded and `supported_architectures` names `os`, `cpu` and `libc`, none of them `current`. Otherwise it stays non-reproducible, as today: the default, host-dependent install keeps working unchanged.
- The repository's contents hold no absolute path and nothing of the output base: the staged project files and `node_modules.bzl` are copies, not links; the pin target reaches its program, the Yarn bundle and the YAML parser by label; the driver's configuration and intermediate files are deleted after the run; error messages name no working path.
- The host is in the key: the module extension passes the host's platform to the install repository as an attribute, because Bazel 8.3.0 does not key repository contents on the host (9.2.0 does). Every label the rule reads is watched explicitly, so it is a recorded input without relying on implicit watching.
- A test fetches one project in two output bases and from two project paths with the contents cache off, requires the trees byte-identical, and scans them for every absolute root it used; it is red on today's code. An acceptance measurement covers four cases (cold, fresh output base with a warm repository cache, fresh output base with a warm contents cache, unchanged rebuild), and an acceptance test fetches in a second fresh output base sharing the repository and disk caches, and requires that Yarn did not run and every action was a cache hit.

Not in this change: repository cache defaults for hosts and runners (manneskjur/oja#4339), and incremental pinning, a separate later change (design.md, Non-Goals).

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `yarn-dependencies`: a new requirement, "Reproducible install repository"; "Refetch on change" gains a scenario for a fresh output base.

## Impact

- `yarn/private/install/repository.bzl`: `repo_metadata`, copies for staged files and `node_modules.bzl`, deletion of the driver's files, explicit watches, the `host` attribute; the generated `BUILD` file's pin target.
- `yarn/private/extensions.bzl`: passes `host`; the extension becomes `os_dependent` and `arch_dependent`.
- `yarn/private/install/pin.cjs`: finds its configuration, the Yarn bundle and the YAML parser through runfiles.
- `yarn/private/install/driver.js`: error messages without working paths.
- Tests: `tests/integration/install_reproducible_test.sh`; README "Installing a project's dependencies".
