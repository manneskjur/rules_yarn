## Why

Tools read a package's name from its path, as what follows the last `node_modules`. An installed package was at `node_modules/.store/<key>/package`, where Yarn's `pnpm` linker puts it, so `require-in-the-middle`, on which OpenTelemetry's instrumentation is built, read the name `.store` there. A hook for every package was never called, nor one for a file inside a named package, without an error.

## What Changes

- **BREAKING:** a package is at `node_modules/.store/<key>/node_modules/<name>`, as in pnpm and rules_js. The install stays Yarn's, and its link check runs on Yarn's own tree; the place changes where the layout becomes Bazel targets.
- The link Yarn writes from a package to itself goes: the package is at that place.
- A package that depends on another package under its own name, such as another version of itself, stays at `<key>/package`, since the other version's link has its place. `yarn.lock` alone decides which do.
- `YarnNodeModulesInfo.layout_version` is 2.

## Alternatives

- **Nest the other version inside the package's own directory**, at `<name>/node_modules/<name>`, so that no package is an exception. Rejected: it writes into the extracted package, a directory that one action makes and whose content is the package's alone.
- **An attribute for the old layout.** Rejected: it would be a second layout to keep and test, for paths nothing should name.
- **A fallback `node_modules` that holds every package.** Rejected: an undeclared dependency would then be found.

## Impact

`yarn/private/install/layout.js`, `driver.js` and `node_modules.bzl`, `yarn/private/run/plugin.cjs`, `yarn/providers.bzl`; README; tests.

- Anything that names `.store/<key>/package` breaks.
- Every package is extracted, and every script, test and declarations target that uses one runs, once more.
- Paths are longer by the package's name and six characters. On Windows more of them pass 260 characters. Bazel and Node.js, through which the rules' own actions read and write packages, use the form without that limit; another program that a script starts may refuse one.
- What it cannot do: a tool that reads names from paths reads the wrong name for a package that stays at `<key>/package`.

## Sources

- pnpm: https://pnpm.io/symlinked-node-modules-structure
- rules_js 3.6.1, `package_store_directory_path`: https://github.com/aspect-build/rules_js/blob/v3.6.1/npm/private/npm_package_store.bzl
- `module-details-from-path` 1.0.4, which `require-in-the-middle` 8.0.1 uses, takes the segment after the last `node_modules`: `index.js` of the tarball below.

## Pins

New, for `store_paths_test` only, each at an exact version with the registry's `sha512` integrity:

- https://registry.npmjs.org/debug/-/debug-4.4.3.tgz
- https://registry.npmjs.org/module-details-from-path/-/module-details-from-path-1.0.4.tgz
- https://registry.npmjs.org/ms/-/ms-2.1.3.tgz
- https://registry.npmjs.org/require-in-the-middle/-/require-in-the-middle-8.0.1.tgz
