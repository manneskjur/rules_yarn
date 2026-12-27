## Why

`yarn_production_archive` failed to build when a workspace's production dependency was a package for none of the install's `supported_architectures`, a development dependency of the same name hid it, and every other dependent had it as an optional one (manneskjur/oja#5310). With `"dependencies": {"hidden-system": "npm:tool-aix-ppc64@1.0.0"}` and `"devDependencies": {"hidden-system": "npm:left@1.0.0"}`, an archive for Linux or macOS gave:

    YN0056: tool-aix-ppc64@npm:1.0.0: Cache entry required but missing

The install sees the package as optional for all and for no platform it names, so Yarn disables it (`Project.disabledLocators`) and fetches no file of it. `yarn workspaces focus --production` drops the development dependency, finds the package is not optional, and wants the file whatever the platform. `take-hidden-platform-packages` gave the archive each such file the install has, and left this case, where it has none, as a limit.

## What Changes

- The install's graph names the cache file of such a package where an archive may need it. For one of the registry, an action makes that file from the pinned tarball, as one does for the original of a patched package. One that a `patch:` entry changes, the install has Yarn make, from the original it fetches for every platform; where the patch does not apply, only an archive that needs the package fails, with the package's name and Yarn's reason in place of the message above. Any other error fails the install. The archive takes either by the rule there is.
- An archive may need it when a workspace reaches it by no surely optional dependency. A workspace's own optional dependency is not surely one where the workspace has the same package by that name without the optional entry too, from its `dependencies`, its `devDependencies` or `packageExtensions`, since `manifests` may leave the optional entry out. What `dependenciesMeta` marks as optional is, since `manifests` cannot change that field.
- That covers a case with no development dependency: Yarn settles whether a package's dependencies are optional when it first visits the package, so one workspace's optional dependency can disable what another's required one needs.

## Capabilities

### Modified Capabilities

- `yarn-dependencies`: what an archive takes of packages for no platform the install names.

## Impact

`plugin.cjs` and `driver.js` under `yarn/private/install/`, `production_archive_test`, `plugin_test`, the test registry, README. An archive that was built has the same content: Yarn lays out none of the packages it does not need.

An install with `production_cache` and such a package of the registry downloads its tarball when a target of it is analysed, since the rule that makes its packages is one target. The repository rule cannot tell which archives there are, nor whether one's `manifests` leave an entry out. An install without such a package downloads what it did, and so does one without `production_cache`.
