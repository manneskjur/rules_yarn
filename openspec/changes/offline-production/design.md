## Context

The install repository has every package's tarball by its pinned integrity, and Yarn's cache made from them. An archive needs those, the manifests and the lockfile, and nothing of the workspaces' sources.

## Decisions

### Yarn lays the archive out

The action runs the pinned Yarn's own `workspaces focus` with the `node-modules` linker, and archives what it writes. Nothing here decides which packages belong, where they are hoisted or which files are executable.

### The platform is the target's

The operating system and CPU are read from the target platform's constraints with `ctx.target_platform_has_constraint` (Bazel 8.3.0, `StarlarkRuleContextApi`), so a transition gives each platform its archive and a rule that packages one cannot name another by mistake. `@platforms` 1.1.0 has no libc constraint, so a Linux target must say its own. A default would give an image of the other libc binaries that do not load.

### An action names what it uses

The cache files that only some platforms use are recorded with the platforms, from Yarn's own `structUtils.isPackageCompatible`, and an action takes those of its platform. Yarn asks for no package that its `supportedArchitectures` leave out, but for two kinds (`Project.disabledLocators`, `Project.fetchEverything`, Yarn 4.18.0): the original of a patched package, a resolution no package installs, and a package some dependent needs without calling it optional, which Yarn fetches on every platform and lays out on its own (`NodeModulesLinker`). Both are inputs of every archive.

Every file is an argument of its own in a parameter file, never text made from its path. Bazel rewrites only such arguments under path mapping (`supports-path-mapping`, `Args.add`), which makes one action of every configuration's.

### What holds the archive to the lockfile

- `yarn workspaces focus` has no `--immutable`. It asks the registry for a range the lockfile lacks, which has no network, but takes a `portal:` or `link:` dependency the lockfile lacks as it is. The plugin compares every resolution with the lockfile. The install refuses such a project as it is fetched, so this holds for what reaches the action some other way.
- Yarn checks each cache file against the lockfile's checksum. It writes no checksum for a package only some platforms use, so refusing an entry without one would refuse ordinary projects. Those rest on the tarball's integrity in the pin file, which Bazel checks.
- A manifest given in place of a project's may only leave dependencies out.
- The network is refused three times: by Bazel (`block-network`), by Yarn (`enableNetwork: false`), and by the plugin, which answers a project plugin's request from the pin file and fails the archive for any other, though the plugin that made it goes on without it.

### Lifecycle scripts

`enableScripts: false` does not stop a package whose `dependenciesMeta.<name>.built` is `true` in the root's manifest, nor a workspace's own `preinstall`, `install` and `postinstall`, and `yarn workspaces focus` has no `--mode=skip-build` (Yarn 4.18.0, `Project.linkEverything`). The driver takes both out of its copies of the manifests. The workspaces' sources are not there for such a script to use.

## Known limits

- A package that `build` compiles is archived as published. Its build is an action of the install's own, after Yarn's cache.
- An archive is written whole again when any dependency in it changes.

## Relation to `production`

Both are the same focus. `production` gives data over package artifacts for a rule that places each one, checked against Yarn's tree as the install is fetched. An archive is one file, for several platforms and manifests, made only when built. Neither can be made from the other: a closure holds no bytes of its own, and an archive has no labels for its packages. The README says when to use which.
