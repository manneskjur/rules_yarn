## Why

A run's inputs hold the sources of every workspace the run's workspace
reaches, because its imports resolve to them. So a type check or a compilation
of one workspace runs again whenever any workspace below it changes by a
character. TypeScript needs only a dependency's declarations, which most edits
leave as they were; a project whose workspaces' `package.json` files name
TypeScript sources as entry points has no declarations to give it.

## What Changes

- A rule, `yarn_declarations`: it type-checks one workspace with the TypeScript
  that workspace resolves and the consumer's tsconfig, and gives its
  declarations as one directory.
- Workspaces it depends on are named in `deps` and take part through their own
  declarations. Imports resolve by package name: `main`, `types`,
  `typesVersions`, `exports` and `imports` entries that name a TypeScript source
  name its declaration for dependents. Dependencies' sources are not inputs.
- `test_srcs` are type-checked and leave no declarations.
- JavaScript is a second directory, on request, which dependents never take.
- A provider, `YarnDeclarationsInfo`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `yarn-execution`: compiling a workspace's declarations.

## Impact

New: `yarn/private/declarations/`, the rule in `yarn/defs.bzl`, the provider in
`yarn/providers.bzl`. An install's workspace target also says which of its files
are not copied sources. The run's driver exports what the new one shares with
it. Development only: TypeScript 5.6.3's tarball, which the integration test
serves from its registry. No existing rule changes.
