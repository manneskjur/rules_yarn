## Why

A package-script run (`yarn_run`, `yarn_run_test`) had Yarn find the installed packages through Yarn's private install state: the install kept `.yarn/install-state.gz`, a v8-serialised internal format, with the project's path replaced by a placeholder, and each run checked it against the lockfile with a copy of Yarn's checksum, relocated it to its scratch root and handed it back to Yarn (`state.js`, `keptInstallState`, `restoreState`). The format can change in any Yarn release without notice, and the checksum was a second definition of Yarn's. The dependency build path (`builds.js` and the install driver) read each named package's `package.json` by hand and decided which of its lifecycle scripts Yarn would run with a rule of its own, though Yarn publishes that decision. The repository owner's rule: use Yarn's published API, never its private internals, and keep the ruleset's own policy only where Yarn publishes nothing, labelled so.

Yarn publishes what replaces both. A plugin may register a linker (`Plugin.linkers`, Plugin.ts:191 at `@yarnpkg/cli/4.18.0`; the `Linker` interface, index.ts:24), which is how Yarn's script API finds a package (`findPackageLocation`); and `@yarnpkg/plugin-pnp` exports `jsInstallUtils.extractBuildRequest`, the function Yarn's own pnpm and node-modules linkers call to decide a package's build scripts. A spike ran a workspace's scripts through such a linker over the pnpm linker's tree with no install state and matched real `yarn run` byte for byte in 29 comparisons (design.md, Evidence).

## What Changes

- A Yarn plugin of the run's own, `yarn/private/run/plugin.cjs`, which the run driver lists in the run's home configuration. It registers a linker, selected by `nodeLinker: rules-yarn-tree`, that answers where each package is from the `node_modules` tree on disk: a workspace at its directory, any other package at the target of the link the pnpm linker wrote for it beside a package that depends on it, looked for there only, along Yarn's resolved dependency graph, so each gets the copy the pnpm linker gives it. A package not on disk fails, as the pnpm linker fails for one its record lacks. It refuses to install, in Yarn's `validateProject` hook, before anything is resolved. And it gives Yarn a command, `yarn rules-yarn-run <workspace> <script> [args...]`, which reads the project, resolves it from the lockfile alone and runs the script with `scriptUtils.executeWorkspaceScript`, the function `yarn run` itself ends in.
- The run starts that command in the workspace's directory with `nodeLinker` set to `rules-yarn-tree`. The install no longer keeps Yarn's install state; the run no longer checks, relocates or writes one. A `yarn` a script runs writes the state Yarn makes itself, at the run's `installStatePath` in scratch space, outside the project root.
- **Behaviour change.** A script that reads Yarn's configuration sees `nodeLinker` as `rules-yarn-tree`, not `pnpm`. A binary of a workspace that has peers now runs from a dependent; Yarn's own pnpm linker gives that workspace's peer instance a path inside Yarn's virtual filesystem, which no process outside Yarn can open, so `yarn run` could not run it.
- Removed: `yarn/private/install/state.js`, `install_state.bin` in the install repository, the `install_state`, `install_name` and `yarn_version` fields of the run's provider, `tests/install/state_test.js` and the `yarn_bundles` test repository it alone used, and the run's stale-state refusal, which has nothing left to check.
- Dependency builds: the install plugin's hook reports, for each installed package, the build Yarn would make of it, from `jsInstallUtils.extractBuildRequest` over the package's manifest as Yarn reads it (`Manifest.tryFind`), whether it has a `binding.gyp` (`jsInstallUtils.hasBindingGyp`) and its `dependenciesMeta` (`Project.getDependencyMeta`). The driver holds each package named in `build` to that report, by its locator's name and version, instead of reading `package.json` itself. A named package whose build the project turns off (`dependenciesMeta.<name>.built: false`) is refused with Yarn's reason. Whether Yarn would build a package for an architecture is decided per architecture `supported_architectures` declares, with `structUtils.isPackageCompatible`, not for the host; since the build does not select among targets, a named package not compatible with every declared architecture is refused, naming them (design.md). A lifecycle script that is not a string is now ignored, as Yarn ignores it, rather than refused.
- Kept as the ruleset's own policy, labelled in code and design.md: that only `node-gyp rebuild --release` (or `prebuild-install || node-gyp rebuild`) may be built, and the node-gyp action's environment, since the build runs outside Yarn in a Bazel action (design.md, Gaps).

Not in this change (the next layer): `production.js` reading `.yarn-state.yml` and `.package-map.json`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `yarn-execution`: "Package scripts" (added by `run-package-scripts`, which must be archived first) no longer checks an install state, and loses its two install-state scenarios; a new requirement, "Package scripts find installed packages in the tree".
- `yarn-dependencies`: a new requirement, "Yarn decides a named package's build".

## Impact

- `yarn/private/run/`: `plugin.cjs` (new), `driver.js` (runs the plugin's command; no install state), `run.bzl` (the plugin as an input, no state), `info.bzl` (provider fields removed), `BUILD.bazel`.
- `yarn/private/install/`: `state.js` removed; `driver.js` (no kept state; builds from the hook's report), `plugin.cjs` (each package's build, `OUTPUT_VERSION` 2), `builds.js` (policy over Yarn's build request), `node_modules.bzl` and `repository.bzl` (no `install_state.bin`), `BUILD.bazel`.
- Tests: `tests/run/plugin_test.js` (new), `tests/run/driver_test.js`, `tests/install/builds_test.js`, `tests/install/plugin_test.js`, `tests/integration/run_scripts_test.sh`, `tests/integration/install_builds_test.sh`; `tests/install/state_test.js` and `tests/install/yarn_bundles.bzl` removed, with their `MODULE.bazel` entry.
- README: how a run finds the installed packages, what a script sees of it, and how a named package's build is decided.
