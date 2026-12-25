## Why

Leaving a setting out can drop part of a project without a word. An install without `yarnrc` ignored the project's `.yarnrc.yml`, with the plugins it lists: a project with a plugin listed built, and with `yarnrc` named the same project was refused. A `yarn_declarations` whose glob matches nothing built an empty set of declarations.

Other settings only repeat what the ruleset can find: where the lockfile is, which patches it applies, which Yarn the install ran.

## What Changes

- `lockfile`, `pins` and `yarnrc` default to `yarn.lock`, `yarn_pins.json` and `.yarnrc.yml` beside `package_json`.
- Without `yarnrc`, a `.yarnrc.yml` between the project and the root of its Bazel repository is refused, since Yarn would read it too.
- A missing lockfile, or a missing file named in `yarnrc`, is refused by its path and attribute.
- **BREAKING**: `yarn.install` loses `patches`. The lockfile names every patch file.
- **BREAKING**: `yarn_production_archive` loses `yarn`. The install's own Yarn makes the archive.
- `:production_inputs` of an install without `production_cache` says so, where there was no such target.
- `yarn_declarations` with neither `srcs` nor `test_srcs` is refused.

## Capabilities

### Modified Capabilities

- `yarn-dependencies`: where an install finds the project's files, and an archive its Yarn.
- `yarn-execution`: declarations need a source.

## Impact

`yarn/private/extensions.bzl`, the install, pin and archive rules under `yarn/private/install/`, `yarn/private/declarations/declarations.bzl`, their tests, `e2e/install/` and the README.

A consumer deletes `patches` from each `yarn.install`, and `yarn` from each `yarn_production_archive`. One whose `.yarnrc.yml` was not named gets its settings now, so its install may change or be refused.
