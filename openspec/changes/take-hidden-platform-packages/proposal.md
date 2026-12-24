## Why

`yarn_production_archive` failed to build when a package for another platform was a workspace's production dependency, a development dependency of the same name hid it, and every other dependent had it as an optional one. For `app` with `"dependencies": {"x": "npm:tool-darwin-x64@1.0.0"}` and `"devDependencies": {"x": "npm:left@1.0.0"}`, beside a workspace with the first among its `optionalDependencies`, a Linux archive of `app` gave:

    YN0056: tool-darwin-x64@npm:1.0.0: Cache entry required but missing

The install resolves the project with the development dependency. So it sees the package as optional for all, Yarn marks it as one for its own platform alone (`Project.conditionalLocators`), and the rule leaves its cache file out for another. `yarn workspaces focus --production` drops the development dependency, finds the package is not optional, and fetches it whatever the platform.

## What Changes

- The graph the install reports for archives tells the optional dependencies from the others, by the test Yarn has. An archive takes, whatever its platform, the cache file of each package it reaches by no optional dependency.

## Impact

`yarn/private/install/plugin.cjs` and `offline_production.bzl`, a comment in `driver.js`, `production_archive_test`, `plugin_test` and `refused_dependencies_test`, README. An archive's bytes do not change: Yarn takes what it needs of the files it is given. A few archives of another platform are given files they were not:

- One that failed without them. That is not only the hidden case: Yarn settles whether a package's dependencies are optional when it first visits the package, so of two workspaces that share a package, one having it as optional, an archive of the other could fail too.
- One whose `manifests` replace a workspace's `package.json`. The replacement may leave out the entry that makes a dependency optional, which the rule does not read. So the archive takes for every platform the optional dependencies of that workspace: all of them if it keeps the workspace or reaches it, and otherwise those `packageExtensions` gives it. Such an archive could fail before.
- One with development dependencies (`production = False`) of a workspace that hides such a package. Yarn takes the development dependency there, unless `manifests` leave it out.
- One of a project where Yarn's order, in the archive as in the install, takes as optional a package that is also reached by no optional dependency, or where a required package of another platform has peer dependencies. The file is not needed there. The rule cannot tell without repeating Yarn's resolution, and an extra input costs a transfer where a missing one fails the build.

## Known limits

- An archive that needs a package for none of the install's `supported_architectures` fails as it is made, with Yarn's `Cache entry required but missing`, as before: the install holds no file of it. Refusing it at analysis was tried and dropped. Whether Yarn needs the file depends on the order it visits packages in, so the refusal also failed archives that build.
