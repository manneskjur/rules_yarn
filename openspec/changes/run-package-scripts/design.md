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
- A prototype rule in `e2e/install` (Bazel 9.2.0, darwin-sandbox, `block-network`), 2026-12-10: given the install state of a real `yarn install` of the same project, with its project root rewritten to the action's scratch root (the state is `v8.serialize`d and gzipped; every string under the old root rewritten, keys included), `yarn run` in workspace `packages/app` ran a script that required, from the workspace's copied `index.js`, a workspace dependency, a `link:` directory, a package only the root depends on and a root file; ran `yarn --version` (4.18.0); saw `npm_package_name` and `npm_lifecycle_event`; and wrote `dist/`, moved to a declared directory. At the root, `tsc --outDir dist-tsc --declaration spike.ts` ran from Yarn's binaries and wrote declarations. Each action took about 0.7 s in `yarn run`, building the scratch root 5 ms.

## Goals / Non-Goals

Goals: run any of a workspace's `package.json` scripts as an action or a test, exactly as `yarn run` runs it in a checkout, with only declared inputs, and get what it writes as declared outputs.

Non-goals: running dependencies' lifecycle scripts (that is `build`); `bazel run` of a long-running script (`start`); persistent workers; per-tool rules (Jest, tsc, ESLint) — a consumer that wants those writes them over these.

## Decisions

### Through Yarn, not an imitation of it

The action runs `node <the install's yarn.js> run <script> <args>` in the workspace. Yarn's portable shell, its environment (`npm_package_*`, `npm_lifecycle_event`, `INIT_CWD`, `PROJECT_CWD`, `npm_config_user_agent`), its binary shims and its `yarn` on `PATH` are then Yarn's, at the version the install selected. The alternative, running the script with `sh` and a hand-built `PATH`, differs on scripts that use the portable shell's syntax or call `yarn`, and would have to follow each Yarn release. Cost: Yarn resolves the project from the lockfile in each action (0.3 s on the largest lockfile at hand).

### Yarn's install state, from the install, relocated per action

The install driver already runs `yarn install --immutable --mode=skip-build` to lay the project out; Yarn writes its install state then. The driver keeps it, with the project root it was written under replaced by a fixed placeholder, so the install repository's content does not depend on the output base, and the install repository exports it. The run's driver replaces the placeholder with its scratch project root and gives the result to Yarn through `installStatePath`.

The state is Yarn's internal format, not an API: a Yarn version that changes it breaks the run, and the tests show it for each version in `yarn/private/versions.bzl`. The relocation is generic (every string under the root, keys included), so it depends on the state holding the root as a path prefix, not on its structure. The alternative, running scripts without Yarn, gives up Yarn's shell and environment and cannot run a script that calls `yarn`, since that `yarn` would need the same state.

### Where the script runs: a scratch project root

What a script writes must become a declared output of the rule's own package, and nothing may be written into the install's outputs, which other actions read. In the action's scratch directory the driver builds the project root as a checkout has it:

- the root's `package.json`, the lockfile and the run's configuration, copied; the root's other files as links (a workspace may read them, as `e2e/install`'s does);
- the workspace's own files (its part of `sources`), copied, so a tool sees them at their project paths and writes beside them;
- the workspace's `node_modules` and the root's, and the directory of each workspace it reaches, as links to the installed tree, so that Node.js, resolving from a copied file, finds what the install linked.

After the script, each declared output is moved from the scratch workspace to the rule's output. A copy of the whole closure is not made: the Backstage closure is 3,077 packages.

The prototype settled that Yarn runs a workspace's script in such a root with its sibling workspaces as links, and that `tsc` writes beside copied files. Jest's behaviour over copied tests and linked dependencies, and the copy's cost on the largest Backstage workspace, are measured on that project, where they matter (the consumer's own qualification), not here.

### Configuration

Yarn is given `YARN_RC_FILENAME` naming a file only the run writes, as the install's driver does, so no `.yarnrc.yml` above the scratch directory or in `HOME` is read. It sets `nodeLinker: pnpm` (the layout the install made), `enableNetwork: false`, `enableTelemetry: false`, `enableGlobalCache: false`, `installStatePath` (the relocated state), and the cache and global folders inside scratch. The settings the install carries from the project's `.yarnrc.yml` that shape resolution are carried here too, so Yarn resolves the lockfile as the install did. `HOME`, `TMPDIR` and `XDG_*` point into scratch. The action is tagged `block-network`.

### Rules

- `yarn_run(name, workspace, script, args = [], srcs = [], outs = [], out_dirs = [], env = {})`: `workspace` is a workspace target; `srcs` are extra inputs placed at their project paths (generated files, other workspaces' outputs); `outs`/`out_dirs` are paths relative to the workspace.
- `yarn_run_test(name, workspace, script, args = [], data = [], env = {})`: the same, as a test; scratch is under `TEST_TMPDIR`.

A script absent from the workspace's `package.json` fails before Yarn runs, naming the scripts it has.

## Risks / Trade-offs

- Each action resolves the lockfile (0.3 s on 31,485 lines); measured, not avoided.
- A tool that writes outside the workspace (a cache in the project root, say) writes into scratch, and what it wrote is lost; declared outputs are only under the workspace. Known limit.
- Sources are copied per action; on the largest Backstage workspace to be measured in the spike.
