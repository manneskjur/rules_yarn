## Why

Everything must be cheap when nothing has changed. Today a fresh output base runs Yarn again for every install, even with every tarball in the repository cache: the install repository is not marked reproducible, so Bazel's repository contents cache never keeps it. A consumer builds images in fresh output bases on shared machines and CI runners, where that costs a full Yarn install and production focus per build; on its 46-workspace project a plain `yarn workspaces focus backend --production` alone took 1 min 22 s. Bazel 8.3.0 and 9.2.0 both keep a reproducible repository's contents under the repository cache and reuse them in any output base, keyed on the rule, its attributes and the inputs it recorded (design.md, Evidence). The install repository can qualify once its contents depend only on what that key covers.

## What Changes

- The install repository returns `repo_metadata(reproducible = True)` whenever the install succeeds and the host it is given determines everything `current` resolves to: always on macOS, and on Linux when the host's libc is known. `supported_architectures` keeps its meaning and its default, the host's.
- The repository's contents hold no absolute path and nothing of the output base: the staged project files and `node_modules.bzl` are copies, not links; the pin target and `yarn_project` reach the Yarn bundle by label, and the pin program finds its modules and configuration through runfiles; the driver's configuration and intermediate files are deleted after the run; error messages name no working path.
- The host is in the key: the module extension passes the install repository a `host` attribute (system, CPU and, on Linux, libc), because Bazel 8.3.0 does not key repository contents on the host and 9.2.0 does not key libc; an install whose `host` is not the one it runs on (an output base kept across a change of libc) installs for the real host and is not reproducible. Node.js, bsdtar and the Yarn bundle are watched explicitly, since `path(label)` watches nothing by default.
- A test fetches one project in two output bases and from two project paths with the contents cache off, requires the trees byte-identical, and scans them for every absolute root it used; it is red on today's code. An acceptance measurement covers four cases (cold, fresh output base with a warm repository cache, fresh output base with a warm contents cache, unchanged rebuild), and an acceptance test fetches in a second fresh output base sharing the repository and disk caches, and requires that the repository is the cached one and every spawn a disk-cache hit. The existing integration tests run with the contents cache disabled, so that a cached tree does not make them vacuous. The reproducibility test also runs under Bazel 8.3.0, through a second pinned binary.

Not in this change: repository cache defaults for hosts and runners, which are the consumer's, and incremental pinning, a separate later change (design.md, Non-Goals).

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `yarn-dependencies`: a new requirement, "Reproducible install repository"; "Refetch on change" gains scenarios for an overridden Yarn distribution and a moved project.

## Impact

- `yarn/private/install/repository.bzl`: `repo_metadata`, copies for staged files and `node_modules.bzl`, deletion of the driver's files, explicit watches, the `host` attribute; the generated `BUILD` file's pin target and `yarn_project`.
- `yarn/private/extensions.bzl`: passes `host`.
- `yarn/private/install/pin.cjs`: finds its configuration, the Yarn bundle and the YAML parser through runfiles.
- `yarn/private/install/driver.js`: the host check; error messages without working paths.
- Tests: `tests/integration/install_reproducible_test.sh`, `consumer.sh` (contents cache off by default), a Bazel 8.3.0 pin in `MODULE.bazel`, `driver_test`; README "Installing a project's dependencies".
