## Why

Before a run starts, its driver looks up every installed package it is given and every link between them, one at a time: one `lstat` for each. A consumer's smallest TypeScript package has 7,174 of them (1,600 packages and 5,574 links) and its larger ones up to 9,717, so a run makes more of these lookups than the 1,800 or so of a whole `tsc` over the smallest.

On a local disk they take well under 0.15 s together. Buildbarn's workers serve a build directory over FUSE and fetch each directory of it when it is first looked at. In 20 traced runs of the consumer's declarations actions there, each opened with 1.7 to 14 s (median 4.1 s) of back-to-back reads, 4,500 to 12,000 of them. That is the most this change can save in one run. The traces do not name what was read, so that the lookups are what caused those reads is an inference from their number and place.

## What Changes

The driver no longer looks a package or a link up. It tells the store from the packages' paths, as before, and still refuses a package that is not at its place in a store, and packages in more than one.

What the lookup guarded, and what guards it now:

- `b0d7a5f` added it when the driver was given the store's path apart from the listing, so that a store that did not hold a listed package was refused.
- `c8708f7` took the store from the packages' own paths instead, and kept the lookup. Since then it could only find that Bazel had not put an input in place.
- The depset the listing is written from is among the action's inputs or the test's runfiles (`info.files` in `run.bzl`, `info.installed` in `declarations.bzl`), so a listed package is a declared input, which Bazel makes or fails without.

## Impact

`yarn/private/run/driver.js`, which `yarn_run`, `yarn_run_test` and `yarn_declarations` share, and its test. No attribute, output or message of a run that works changes.

What the approach cannot do: should a package be missing all the same, the driver does not say so. The program that loads it does, with its own error, unless it lets the package be missing: a script may take it for an optional one, and `tsc` under `skipLibCheck` gives the type `any` to what an installed package's declarations name and cannot find, and says nothing.
