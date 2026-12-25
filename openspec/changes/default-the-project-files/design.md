## Context

Two ways to leave something out went unnoticed, both seen in a copy of `e2e/install` with one edit (Bazel 9.2.0, macOS arm64): `yarnrc` left out with a plugin listed, and `yarn_declarations` with no `srcs`, each built with exit code 0.

## Decisions

### A file beside `package_json`, through `Label.same_package_label`

`same_package_label` is documented, and not deprecated, at 8.3.0 and 9.2.0 ([Label](https://bazel.build/rules/lib/builtins/Label#same_package_label)); `Label.relative` is deprecated. Where the label's name holds a directory, as in `//:site/package.json`, the default keeps it (`extensions_tests.bzl`).

### The plan reports the patches

The install already has Yarn read the lockfile before it installs, and that step passes without the patch files. So it reports each patch file, and the fetch then stages and watches it: no other Yarn run. A patch outside the project is refused by that step, as before. The pin target reads only the lockfile, which records the hash of each patch, so it stages none, and leaves refusing one to the install.

A project plugin that reads a patch file while Yarn resolves does not find it in the plan or the pin target, as it finds no file that `plugin_inputs` leaves out. Naming it there stages it for both.

An edit of a patch runs the install again, and Yarn refuses it with `YN0028`, since `yarn.lock` records the old hash.

### Settings above the project are refused, not merged

Yarn reads a `.yarnrc.yml` in each directory above the project (`Configuration.findRcFiles`, 4.18.0) and merges them. The install takes one file. Merging would copy Yarn's rules for it; ignoring the others is what this change is against. So a file above the project is refused, by name, and `yarnrc` settles it. The search stops at the root of the Bazel repository. Above it is mostly the host's, such as the file in a home directory, and an install reads nothing of the host's. Only the reason a file is there tells the two apart, so one above the Bazel repository but inside a larger checkout is not read either, and the README says so.

Each place searched is watched, so that a file which appears there later is refused by the next build.

### `lockfileFilename` is refused when it disagrees

Yarn 2 and 3 took the lockfile's name from this setting. Yarn 4.18.0 has none and refuses the file ("Unrecognized or legacy configuration settings found", seen by running it), but an install never gives Yarn the file, so it would have used a leftover `yarn.lock`. Defaulting `lockfile` to the setting would need the file parsed in the module extension, which reads no YAML, to support a file Yarn itself refuses.

### One Yarn

An archive's cache files are made by the converter of the install's Yarn, from a graph that Yarn resolved. Another Yarn had no use but to fail, so the attribute goes.

### Tried on a real project

2026-12-25, macOS arm64, Bazel 9.3.3: a project with 3022 packages, five patches and one `.yarnrc.yml`, at its root. With `patches` deleted, and again with `lockfile`, `pins` and `yarnrc` deleted too, the fetch is not refused. Next to the install the parent commit makes with the old lines, every file is the same but one line of the generated `BUILD.bazel`, which names the install's Yarn. The fetches ran side by side and each took 21.7 s.

### Defaults that stay

| Setting | Left out |
| --- | --- |
| `package_json`, `name` | An error |
| `local_plugins`, `external_plugins` | Refused by name. Enabling one trusts code, so it stays a decision |
| `project_manifests`, `manifest_fields` | More runs, never another result |
| `sources` | A workspace's target fails, naming it |
| `production`, `hoisted`, `production_cache` | No target, or a refusal that names the attribute. Each costs work or needs platforms named |
| `verify_links` | On, which is the strict choice |
| `yarn_run`'s `ci`, `env`, `reached_workspaces_only` | More runs, never fewer |
| An archive's `workspaces`, `production`, `libc` | All of them; no development dependencies; an error on Linux |
| `plugin_inputs` | See the limits below |
| `build` | See the limits below |
| `supported_architectures` | The host's, as in Yarn. A target for another platform then builds with the host's packages, which a separate change is to refuse |

## Risks / Trade-offs

- **Naming `yarnrc` makes it the only settings file read.** Others that a developer's own Yarn merges in are ignored. Where one shapes the resolution, the install fails with `YN0028`.
- **A file a plugin reads and `plugin_inputs` leaves out cannot be found.** Yarn publishes no list of what a plugin reads. A plugin that needs the file fails; one that goes on without it does so unnoticed. The README says so.
- **A package that needs `build` and is not named there installs without its native module.** The fetch cannot tell it from the many whose build scripts a project does not need. `require` of it fails. The README says so.
