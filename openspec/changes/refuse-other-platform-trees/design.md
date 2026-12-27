## Which packages, and for which platforms

`Project.disabledLocators` is what Yarn left out: optional packages that match none of the declared architectures. The plugin reports, for each, the platforms it is for, among those the constraints of `@platforms` name in Node.js's words (`platforms.bzl`, the table `yarn_production_archive` already had). It asks Yarn's own `structUtils.isPackageCompatible`, so `"os": ["!win32"]` means what it means to Yarn. Yarn tests the declared systems together, so a package that excludes one of them is left out for the others too. It is refused for those, and once the install names both, with a libc for Linux, the message says that no install for both has it.

Where the install has a libc, named or the host's, a package that would match a declared architecture but for its libc is for none of them. Without that rule, an install for Linux on x64 with glibc would fail a build for Linux on arm64 because of a musl package that has no `cpu`, though its glibc sibling is in the tree.

Where it has none for Linux, no libc's package is in the tree, and each is refused. That is what Yarn makes of `os` and `cpu` alone on a Mac, whose own libc is none, so the message says to name the libc too.

A required package is never left out: Yarn lays it out whole, whatever its `os`.

## The package's action fails, not the analysis

One rule declares every package of the install, so to fail its analysis would fail the dependencies that have no such package. A failing action in place of the one that unpacks the package fails exactly the targets that hold it: a dependency's, a workspace's, the whole tree, and what takes them. `fail-native-builds-when-run` settled the same question for native modules, and both use one helper now.

`target_compatible_with` was the other way. Bazel would then skip the target without a word in `bazel build //...`, where the mistake is one the user can fix.

## A script that runs on the host

`yarn_run` and `yarn_declarations` take the tree of the target platform, and their action runs on the execution platform. So a bundle made for Linux on a Mac ran the Mac's `esbuild` from the tree of an install that named nothing, and came out right. It fails now. The rule cannot tell it from a script that copies `esbuild` into its output, which came out wrong. With both platforms named, the tree is right for either, so that is what the README asks. Taking the tree for the execution platform instead would be wrong for the second script, and would build every package in two configurations.

## Production closures and the hoisted layout

They are not checked, on purpose. Both refuse an install that does not name `os`, `cpu` and `libc`, so neither takes the host's platform because an attribute was forgotten. Both are data that a target of another platform may take, such as a Linux image made on a Mac, and both carry `architectures`. Neither holds a left out package: Yarn's `node-modules` linker leaves no directory for one.

`yarn_production_archive` already refuses a platform the install does not name.

## Limits of the approach

- **libc.** No constraint names the target's, so a package left out for being for another libc than the install's fails nothing.
- **Which packages a project could do without.** Yarn calls `fsevents` and `esbuild`'s binary alike optional, so both fail a target.
- **The platform an action runs on.** The tree is compared with the target platform. An install that names only Linux still gives a script on a Mac Linux binaries, as before.
- **A platform without an `os` or `cpu` constraint, or with one Node.js has no name for.** Which packages it needs cannot be told, so a target that holds any left out package, but one left out for its libc alone, fails for it, saying which constraint is missing. That is so even where the platform has one of the two and the package is for another: a CPU without a name here may still be one the package names, such as a mips. `yarn_production_archive` refuses such a platform too.
