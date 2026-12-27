## Why

`yarn.install` refuses a Windows host. The install is a repository rule, so it runs where Bazel does, and a build started on Windows cannot get past it even when every action goes to a Linux executor.

## What Changes

- `yarn.install` installs on Windows, on x86-64 and ARM64.
- With `supported_architectures` named, a Windows host makes the install that Linux and macOS make, byte for byte, so that hosts share a remote cache.
- Packages are unpacked, and `yarn_run` runs, on Windows as well as on an executor that a build on Windows sends them to.
- On Windows an install needs Bazel 8.6.0 or later. Elsewhere the oldest Bazel stays 8.3.0.
- `yarn_run_test`, `yarn_binary`, the pin target, `yarn_declarations`, `yarn_production_archive` and native modules do not run on Windows itself. `yarn_declarations` and `yarn_production_archive` declare it, so Bazel takes an executor of Linux or macOS for them. A build on Windows can now send the actions and tests of all but native modules, which were not tried, to a Linux executor.

## Capabilities

### Modified Capabilities

- `yarn-dependencies`: the hosts an install runs on, and that they agree.
- `yarn-execution`: what runs on Windows.

## Impact

The install's programs and rules under `yarn/private/install/`, the run driver and plugin under `yarn/private/run/`, `yarn/private/posix/` and `yarn/private/declarations/`, `MODULE.bazel` (Node.js for Windows, toolchains that stand for Linux and macOS, and `bazel_features` as a direct dependency), `.gitattributes`, the CI workflow, a new module in `tests/host_parity/` and the README.

The actions of `yarn_run`, `yarn_run_test` and `yarn_declarations` get another key once, since they are now told where each link leads.
