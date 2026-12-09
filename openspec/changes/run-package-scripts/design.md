## Context

A workspace's target (`@<install>//:<workspace>/workspace`) holds the project's files copied beside the installed tree, the links Yarn writes into the project, and the installed packages its workspace and the workspaces it links reach. Its `YarnNodeModulesInfo.root` is that workspace's own `node_modules`. Nothing runs in it. The consumer this is for runs `backstage-cli package {lint,test,build}` in each of 46 workspaces and, at the root, `tsc` and scripts that call `yarn workspace … build`.

## Evidence

- Yarn 4.18.0 (`repo.yarnpkg.com/4.18.0/packages/yarnpkg-cli/bin/yarn.js`, SHA-256 `fb8b1d20…`), 2026-12-10, macOS arm64:
  - With `nodeLinker: pnpm` and the tree installed, `yarn run <script>` runs with `.yarn/` removed (no install state, no cache), the project read-only, `HOME` empty and `YARN_ENABLE_NETWORK=0`; the script sees `npm_package_name`, `INIT_CWD` and `PROJECT_CWD`, and `node` is a shim Yarn writes to the temporary directory.
  - Without `yarn.lock` it fails: "This package doesn't seem to be present in your lockfile". So the lockfile is an input.
  - In a two-workspace project, running `a`'s script with `b`'s `package.json` absent (`b` depends on `a`, not the reverse) passes.
  - Without an installed tree it fails, "doesn't seem to have been installed", as the pnpm linker looks packages up in it.
  - On the Backstage project's lockfile, relocked by 4.18.0 (31,485 lines), resolving before the script ran took 0.31 s warm, 0.66 s cold.
  - The first of these passes was misleading: `yarn run` without an install state resolves from the lockfile and writes a new install state, but finding a package's location needs the pnpm linker's own record in it (`linkersCustomData` keyed `{"name":"PnpmLinker","version":3}`, with `pathsByLocator` and `locatorByPath`), which only an install writes. That record holds absolute paths (`/private/tmp/e2estate.x4OP/node_modules/.store/esbuild-npm-0.25.0-239cf019a2/package`). Without it, in a Bazel action, `yarn run` fails "doesn't seem to have been installed".
- A prototype rule in `e2e/install` (Bazel 9.2.0, darwin-sandbox, `block-network`), 2026-12-10: given the install state of a plain `yarn install` of the same project run outside Bazel (not the install driver's state, which is what this design uses; see task 1.3), with its project root rewritten to the action's scratch root (the state is `v8.serialize`d and gzipped; every string under the old root rewritten, keys included), `yarn run` in workspace `packages/app` ran a script that required, from the workspace's copied `index.js`, a workspace dependency, a `link:` directory, a package only the root depends on and a root file; ran `yarn --version` (4.18.0); saw `npm_package_name` and `npm_lifecycle_event`; and wrote `dist/`, moved to a declared directory. At the root, `tsc --outDir dist-tsc --declaration spike.ts` ran from Yarn's binaries over two root files. Each action took about 0.7 s in `yarn run`, building the scratch root 5 ms. The prototype linked sibling directories and `node_modules` to the execroot; the plan review showed why that is wrong (below), and nothing about cross-workspace type checking, Jest or `yarn workspace <other>` was exercised.
- Yarn 4.18.0's `restoreInstallState` falls back to re-resolving from the lockfile, without failing, when the state cannot be read or its `lockFileChecksum` differs from the lockfile's; `makeScriptEnv` copies the environment it is given into the script's; `injectEnvironmentFiles` defaults to reading `.env.yarn` (all from the bundle, checked by the plan review).
- `backstage-cli package test` runs Jest in watch mode unless `CI` is set (`packages/cli-module-test-jest/src/commands/package/test.ts`, Backstage `master`, as cited by the plan review); Jest's `--ci`, which makes a missing snapshot fail instead of being written, follows `CI` too.

## Goals / Non-Goals

Goals: run any of a workspace's `package.json` scripts as an action or a test, as `yarn run` runs it in a checkout installed with the pnpm linker, over declared inputs, and get what it writes as declared outputs.

Non-goals: running dependencies' lifecycle scripts (that is `build`); `bazel run` of a long-running script (`start`); persistent workers; per-tool rules (Jest, tsc, ESLint) — a consumer that wants those writes them over these.

## Decisions

### Through Yarn, not an imitation of it

The action runs `node <the install's yarn.js> run <script> <args>` in the workspace. Yarn's portable shell, its environment (`npm_package_*`, `npm_lifecycle_event`, `INIT_CWD`, `PROJECT_CWD`, `npm_config_user_agent`), its binary shims and its `yarn` on `PATH` are then Yarn's, at the version the install selected. The alternative, running the script with `sh` and a hand-built `PATH`, differs on scripts that use the portable shell's syntax or call `yarn`, and would have to follow each Yarn release. Cost: Yarn resolves the project from the lockfile in each action (0.3 s on the largest lockfile at hand).

### Yarn's install state, from the install, checked and relocated per action

The install driver already runs `yarn install --immutable --mode=skip-build` to lay the project out; Yarn writes its install state then. The driver keeps it, with the project root it was written under replaced by a fixed placeholder on path-segment boundaries, so the install repository's content does not depend on the output base; a test compares its bytes across two output bases. The run's driver replaces the placeholder with the real path of its scratch project root and gives the result to Yarn through `YARN_INSTALL_STATE_PATH`.

Since Yarn silently re-resolves when the state is unreadable or stale, the run driver checks before Yarn starts, and fails naming the cause: the state deserializes under the action's Node.js; it holds the `{"name":"PnpmLinker","version":3}` record; its `lockFileChecksum` equals the lockfile's as Yarn computes it.

The state is Yarn's internal format, not an API: a Yarn version that changes it breaks the run, and the tests show it for each version in `yarn/private/versions.bzl`. The alternative, running scripts without Yarn, gives up Yarn's shell and environment and cannot run a script that calls `yarn`, since that `yarn` would need the same state.

### Inputs come from the workspace target

`yarn_workspace` returns a private provider carrying what a run needs from its install: the Yarn entry point, the lockfile, the relocatable state, the carried settings, every workspace's `package.json`, the workspace's directory, the project links, and the workspace's scripts (emitted by the repository rule, which reads each `package.json`). A run's only install input is `workspace`, so a lockfile or state from another install cannot be mixed in, and a script the workspace does not have fails at analysis, naming the scripts it has. A name Yarn would resolve elsewhere (a binary, a colon-named script of another workspace) is refused: the run is for the workspace's own scripts.

### The scratch project root: every project path real inside it

Tools resolve real paths (Node.js, `tsc`, ESLint), so a file reached both through a project path and through a link out of scratch would be two files to them, and a walk up from a real path would leave scratch for the output base. The driver builds, in the real path of the action's scratch directory:

- every workspace's `package.json`, so Yarn's workspace set is the checkout's (`yarn workspace <other>` and `foreach` see every workspace); the root's `package.json` and the lockfile;
- every file of the workspaces the run's workspace reaches (its own, those it links, and the enclosing ones; the root's for a root run), copied, writable by the owner, so an in-place writer works;
- the links Yarn writes into the project (workspace and `link:` dependencies), recreated as the same relative links inside scratch, so they lead to the copies;
- each `node_modules` directory as a real directory whose entries are links to the store, and `node_modules/.store` as links to the installed store packages, the one place scratch leads out. A package in the store reaches only the store, and resolution from it walks the installed tree; that it can reach store packages outside the run's closure that happen to be in the output base, outside a sandbox or remote execution, is a known limit.

A script whose needs span workspaces it does not reach (a root `tsc` whose `include` names every package, `foreach`) runs over the root's target, whose closure the consumer widens by depending on the workspaces it needs; a project-wide target is not part of this change.

### Outputs and extra inputs at project paths

A rule's package must be the workspace's directory (the root's for the root), checked at analysis, so that a declared output's path in the rule's package is its project path. A consumer then has a `BUILD.bazel` per workspace it runs scripts in, and, since a glob does not cross into a subpackage, its `sources` gathers each such workspace's files through a target in that package: `outs = ["dist/index.js"]`, `out_dirs = ["dist"]` in `packages/app/BUILD.bazel` are the project's `packages/app/dist/...`. Extra inputs (`srcs` for the action, `data` for the test, as rules_js names them) are placed at their project paths: a file of the main repository by its path relative to the project, a generated one by its `short_path` relative to the project. An extra input inside the project that is not under it, or that lands on a copied source, is refused.

A declared output is refused at analysis when it equals or contains a source path or an extra input, overlaps another output, leaves the workspace, or names `node_modules` or `package.json`. After the script, each output is copied (not renamed: scratch may be on another filesystem) with its mode; a symlink in an output is refused, since it would dangle.

### Environment and configuration

The environment is built from nothing. Yarn's settings are `YARN_*` variables, as the install driver sets them, so a Yarn started anywhere in the run sees them: `YARN_IGNORE_PATH`, `YARN_NODE_LINKER=pnpm`, `YARN_INSTALL_STATE_PATH`, `YARN_ENABLE_NETWORK=0`, `YARN_ENABLE_TELEMETRY=0`, `YARN_ENABLE_GLOBAL_CACHE=0`, `YARN_CACHE_FOLDER` and `YARN_GLOBAL_FOLDER` in scratch. `YARN_RC_FILENAME` names a file only the run writes, holding `injectEnvironmentFiles: []` (an empty list has no environment form: `YARN_INJECT_ENVIRONMENT_FILES=""` is read as one path) and the settings the install carries from the project's `.yarnrc.yml`, so no `.yarnrc.yml` above scratch or in `HOME` is read. `HOME`, `TMPDIR` and `XDG_*` are in scratch; `PATH` is Node.js's directory followed by the host's `/usr/bin:/bin`, which a script's shell commands use, a stated non-hermetic input; `TZ=UTC`, `LANG=C.UTF-8`; `CI=true`, so Backstage's test command does not watch and Jest fails on a missing snapshot. `env` may add variables but not set `YARN_*`, `npm_config_*`, `COREPACK_*`, `NODE_OPTIONS`, `HOME`, `TMPDIR`, `PATH` or `CI`, refused at analysis; a consumer that needs `CI` unset says so with `ci = False`.

Network isolation is the `block-network` tag, which Bazel applies only where the strategy can (`ExecutionRequirements.java` at 9.2.0), plus `YARN_ENABLE_NETWORK=0`; the spec says no more than that.

### Rules

- `yarn_run(name, workspace, script, args = [], srcs = [], outs = [], out_dirs = [], env = {}, ci = True)`: an action.
- `yarn_run_test(name, workspace, script, args = [], data = [], env = {}, ci = True)`: a test. Its executable is `yarn_binary.sh.tpl`'s launcher with the run driver as its entry point (the template stays the only generated script); the driver finds its configuration through a runfiles path given in `RunEnvironmentInfo`, builds scratch under `TEST_TMPDIR`, and maps runfiles paths to project paths.

`args` are passed to the script as given, without expansion.

## Risks / Trade-offs

- Each action resolves the lockfile (0.3 s on 31,485 lines); measured, not avoided.
- Every workspace's `package.json` is an input of every run, so editing one reruns them all; the alternative misreports the workspace set to Yarn.
- Reached workspaces' files are copied per action; to be measured on Backstage's largest closure in the consumer's qualification, with this design's copy as the baseline.
- Only the pnpm linker's layout is run; a checkout using `node-modules` hoists, so a phantom dependency that resolves there does not here. The project's Yarn `plugins` are not loaded, so a plugin's script-environment hooks do not run. Known limits, as for the install.
- A tool that writes outside the workspace writes into scratch, and what it wrote is lost. Known limit.
- Yarn's install-state format is internal (above).
