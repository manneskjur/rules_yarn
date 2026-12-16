## Why

`yarn.install` never gave Yarn the project's `.yarnrc.yml`; it carried four settings, because Yarn loads the plugins the file's `plugins` lists and runs their code, and the file's network settings would route around the loopback-only gate. A project that depends on a Yarn plugin could not install: the plugin was silently not loaded, so a dependency only it resolves — Backstage's `backstage:^`, which the Backstage Yarn plugin turns into an npm range from a release manifest it fetches on every install — failed the immutable install. The repository owner's rules: support upstream conventions fully, through Yarn's published API only; options that change trust default to off; defaults fail closed; nothing Backstage-specific.

## What Changes

- **BREAKING** A project whose `.yarnrc.yml` lists Yarn plugins fails to fetch, naming the attribute that enables them, where its plugins were silently not loaded before.
- New `yarn.install` attributes, both off: `local_plugins`, for an entry whose path is inside the project with the file there (what `yarn plugin import` leaves under `.yarn/plugins`), and `external_plugins`, for an entry whose path is inside the project with no file there, which Yarn downloads from its `spec`. Which entries are plugins, and of which kind, follows Yarn 4.18.0's `Configuration.find`, read by the pinned Yarn through `rules_yarn`'s plugin (`rules-yarn-plugins`). An entry's `checksum` is checked with Yarn's `hashUtils.makeHash` for both kinds. An entry outside the project, one Yarn could not load, and a plugin setting `.yarnrc.yml` sets that the install does not carry, are refused whatever the attributes.
- An enabled local plugin's file is staged and watched; an external one's download is pinned by the pin target by SHA-256 and fetched by Bazel (`yarn_pinned_file`), never live. Its path in the checkout is watched either way. `plugin_inputs` stages files the plugins read, such as `backstage.json`.
- Plugin network requests made through Yarn's `httpUtils` are pinned generically through Yarn's published `wrapNetworkRequest` hook: the pin target runs Yarn's lockfile-only resolution in a copy of the project staged as the install stages it, under the install's settings and environment, its recorder alone reaching the network with the developer's transport settings, then resolves again answering only what it recorded, downloads each recorded URL once more through Yarn's client as a short-term reproducibility check, and pins every recorded request, by URL and SHA-256, under `requests`, those the check did not make again as optional; a request the check refuses, one made after resolution, or a URL whose bytes differ between requests, fails the pin. The install fetches each by Bazel, only when it loads project plugins, an optional answer's failure failing nothing, and the hook answers exactly those URLs from those bytes, refusing every other request, which fails the fetch naming the URL and the pin target. The pin target, in a repository of its own (`@<name>_pin//:pin`) that depends on no pinned file, holds to `local_plugins` and `external_plugins`, never runs Yarn in the checkout or loads its plugins there, asks the registry with the plugins the install admits loaded, and writes nothing to the checkout but the pin file. A URL that may carry a credential is never written to the pin file, and every URL shown is redacted. Pinned files and tarballs are fetched with the credentials `.netrc` gives, as well as a credential helper's. Requests a plugin makes another way are not gated, and admitted plugins run with the developer's full environment when the pin target asks the registry: enabling plugins trusts their code.
- The pin file keeps version 1 and gains two optional sections, `plugins` and `requests`, each URL to `{"sha256"}`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `yarn-dependencies`: new requirement "Project plugins"; "Host isolation" no longer says a project plugin is not loaded: one is refused unless enabled, and its network is answered only from the pin file.

## Impact

- `yarn/private/install/plugin.cjs` (`rules-yarn-plugins`, `rules-yarn-record`, `rules-yarn-resolve`, `rules-yarn-transport`, `rules-yarn-secrets`, `rules-yarn-npm-info`, the `wrapNetworkRequest` hook, `rulesYarnRequests`, the plan's plugin-setting refusal), `check.js` (`projectPlugins`), `driver.js` (`plugins` step, `installSettings`' `projectPlugins` and `requests`, the refused-request checks), `pin.cjs` (registry questions, external downloads, recording, the trust gate), `repository.bzl` (plugin discovery, staging, watches, refusals, `plugin_inputs`), `pinned_file.bzl`, `pin_repository.bzl` and `pin_entry.bzl` (new), `tarball.bzl` (`.netrc`), `yarn/private/extensions.bzl` (attributes, the pin file's new sections).
- Tests: `tests/install/project_plugins_test.js` (new) and its test plugin; `driver_test.js`, `plugin_test.js`, `yarnrc_yarn_test.js`, `check_test.js` give the new settings explicitly; `tests/integration/install_plugins_test.sh` (new) with the real Backstage Yarn plugin; `install_host_test.sh`'s plugin case; the fixture registry serves static files and a stand-in `@backstage/errors`.
- README: "Project plugins", the guarantees, the attribute table.
