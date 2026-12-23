## Why

Every package-script run took every workspace's `package.json` and the whole `yarn.lock`. So changing the version of one package, or editing one workspace's `package.json`, ran every action and test of every workspace again, in a project of any size.

The install's own actions had a smaller fault of the same kind. The file an extraction reads was named after the package's position among all the installed ones, and the list a copy reads after the workspace's position. Adding one package or workspace moved the ones after it, and Bazel ran their actions again though what they made was the same.

## What Changes

- `yarn_run` and `yarn_run_test` gain `reached_workspaces_only`, `False` by default. With it, a run's project has the `package.json` of the workspaces its own reaches, and a lockfile of those alone. A workspace reaches itself, the root, the workspaces enclosing one it reaches, those it or its packages depend on, and those holding a `link:` directory it links, as a run's files already followed; and now also the workspace whose `workspaces` declares one it reaches, without which Yarn would not have it in the project. By default a run has every workspace's `package.json` and the whole `yarn.lock`, as before.
- With it, the run's plugin refuses Yarn's commands that look for workspaces through the whole project (`constraints`, `dedupe`, `workspaces list` and `foreach`, `info --all` and the like), naming the attribute. The run then fails even if the script hides the refusal, as a pipe does.
- A workspace whose directory holds another's, the root included, always has every manifest and the whole lockfile, whatever the attribute says. Its scripts are where a project keeps the checks of all its workspaces.
- A run's extra input that is the `package.json` of a workspace it does not have is refused, naming the attribute.
- An extraction's inputs are named after the package, and a copy's after the workspace.

## How

The install's Yarn works out both. Rules_yarn's plugin follows each workspace's dependencies through the project as Yarn resolved it, and writes the lockfile with Yarn's own `Project.generateLockfile`, given only the resolutions reached. The rules take the workspaces reached from there too, in place of a computation of their own, so the files of a run, and the manifests and lockfile of one not given every workspace's, are of the same workspaces.

Rejected:

- **Keeping the whole lockfile and only fewer manifests.** Yarn would resolve, but every version bump would still run everything.
- **An action that splits the lockfile.** Its outputs would be the same files, and it would need Yarn and the project again, which the install has already resolved.
- **Leaving the root's `package.json` out, or passing only some of its fields.** Yarn reads its `workspaces` and `resolutions`, and a script may read any field.

- **Narrowing a run unless told not to.** A script that checks the whole project, given a part of it, passes having checked less: `yarn constraints` of a leaf workspace exited 0 where a workspace it does not reach broke a constraint, and nothing in the project shows Yarn that one is missing. So a consumer asks for it, a rule at a time, or in a macro of its own.
- **An attribute of the install.** A script that needs every workspace would then need a second one, on its rule, to undo it.

## Known limit: tools that find the workspaces themselves

With the attribute, a script or tool that finds the workspaces by a glob over `package.json` files, from the root's `workspaces`, from `yarn.lock` or through `@yarnpkg/core` passes over those the run does not have. The run cannot tell such a tool from any other. Nor does it refuse a command of a Yarn that a tool starts with another `HOME`, where the run's settings are not, nor does the run see a refusal by a `yarn` in the background that outlives the script, nor refuse the command in a copy of the project whose root `package.json` and `yarn.lock` both differ from the run's. `yarn run a:b`, which looks for a script with a colon in its name in every workspace, looks in those the run has: it fails if none has it, but runs it if one does where in the whole project several do, which Yarn refuses as ambiguous. The README and the attribute's documentation say not to set it for one.

## Impact

`plugin.cjs`, `driver.js`, `repository.bzl` and `node_modules.bzl` in `yarn/private/install/`, `run.bzl`, `info.bzl` and `driver.js` in `yarn/private/run/`, their tests, README.

The lockfiles are written only for an install with `sources`, without which no script can run. There is one for every workspace, and a package's entry is in that of each workspace that reaches it. On a project of 79 workspaces with a lockfile of 1.4 MB, they came to 55.5 MB and were written in 1.5 seconds on an Apple silicon Mac. That counts those of the root and of workspaces that hold others, whose runs take the whole lockfile instead. Yarn resolved each of the 79 from its own lockfile and wrote the same bytes back.

What still runs a script with the attribute again, beside the scripts of workspaces that hold others, which run again for any manifest or lockfile change: a change to the root's `package.json` or to any other file of `sources` that belongs to the root, to a package the root depends on, to a setting the install carries from `.yarnrc.yml` other than the limits `pnpmInstallConcurrency` and `taskPoolConcurrency`, to Yarn, to Node.js, or to the ruleset's own run programs.

## Known limit: tests on Bazel 8.3.0

Bazel gives each test's runfiles a repository mapping, and 8.3.0 writes into it an entry for every repository the install names, one for each package version. So there, a change to any version runs every `yarn_run_test` again. Bazel 9.2.0 writes one entry for the extension (`--incompatible_compact_repo_mapping_manifest`, on by default), which 8.3.0 has no option for. A `yarn_run` action has no runfiles, and is not affected.

## Known limit: packages with peers that workspaces share

Yarn installs one copy of a package with peer dependencies for all the workspaces that give it the same peers, in a directory named after one of them. A change to the dependencies of any workspace that uses the package, or adding one that does, can change which it is named after. The others' scripts then run again, and the package is extracted again though its contents are the same. Recorded by the reviewer on Bazel 9.2.0: two workspaces that do not reach each other depended on `autoprefixer` 10.4.20, and changing the `postcss` of one from 8.4.48 to the other's 8.4.49 ran the other's test again. The result is right; the work is wasted.

This change does not fix it. The directory is the name Yarn's `pnpm` linker chooses, which the install takes as it is. Naming these directories after what a package resolves to would fix it, and belongs to the planned change to the names in the store, `name-packages-in-store-paths`.
