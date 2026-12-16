## Context

The install gave Yarn none of `.yarnrc.yml` but four settings (yarnrc.js), so a project's own Yarn plugins never ran: `Configuration.find` loads the plugins an rc file's `plugins` lists before any command, and the install could not let arbitrary code, or its network, into a fetch. Backstage projects depend on the Backstage Yarn plugin, whose `reduceDependency` hook turns `backstage:^` into `backstage:^::backstage=<release>&npm=<version>` from a release manifest it fetches on every resolution (through Yarn's `httpUtils.get`, from `https://versions.backstage.io/v1/releases/<release>/manifest.json`, with a GitHub fallback after 500 ms), so their lockfiles cannot be installed without it.

## Evidence

Runs on macOS arm64 (Darwin 27.2), Node.js 24.22.1, Yarn 4.18.0 (the pinned bundle; sources at tag `@yarnpkg/cli/4.18.0`), Bazel 9.2.0, 2026-12-16.

- **How Yarn loads a plugin** (`packages/yarnpkg-core/sources/Configuration.ts`, `Configuration.find`): for each rc file, outermost first, its raw parsed `plugins` is used only when it is an array; an entry is a string path or a mapping with `path`, `spec`, `checksum`; an entry whose `spec` is in `LEGACY_PLUGINS` is skipped; the path is resolved against the rc file's directory; if a file exists there it is required as it is — `checksum` is not checked; otherwise `spec` must be an http(s) URL, which Yarn downloads with `httpUtils.get`, checks against `checksum` with `hashUtils.makeHash` (SHA-512, hex) when one is given, writes to the path and requires. `YARN_PLUGINS` loads plugins before any rc file's (documented in `docs/advanced/04-technical/plugin-tutorial.mdx`). Plugins are activated in the order loaded, after Yarn's bundled ones. A document wrapped in an `onConflict` marker still has its raw `plugins` read (`project_plugins_test.js`).
- **`wrapNetworkRequest` is published and sees plugin requests.** It is in `Hooks` (`Plugin.ts`, documented: "Called when a network request is being made … to wrap network requests"); `httpUtils.request` runs `configuration.reduceHook(hooks => hooks.wrapNetworkRequest, wrapped, options)` around every request, `get` included, and the network gate (`enableNetwork`) is inside the executor, so a wrapper that does not call it reaches no network. Recorded in the developer's checkout against the real hosts, the Backstage plugin's request was seen and its body hashed — both the primary URL and the GitHub fallback, which fired after 500 ms, with the same SHA-256 — and answered from a file with `enableNetwork: false`, the install succeeding; with no file pinned it was refused, and both URLs written down (scratch runs, `~/Working/ry-plugins-scratch`, not kept).
- **The hook cannot serve an external plugin's own download**: Yarn downloads it inside `Configuration.find` before any third-party plugin is activated, so `reduceHook` runs only Yarn's bundled plugins' hooks then. The install stages the pinned download itself, where Yarn would have written it, and Yarn finds the file and requires it.
- **The real plugin and manifest.** `yarn plugin import https://versions.backstage.io/v1/tags/main/yarn-plugin` with the pinned Yarn wrote `.yarn/plugins/@yarnpkg/plugin-backstage.cjs` (15884 bytes, byte-identical to a direct download) and an entry with its SHA-512 `checksum`; `https://versions.backstage.io/v1/releases/1.58.0/manifest.json` names `@backstage/errors` 1.4.1. Both are fixtures of `install_plugins_test`.

## Goals / Non-Goals

Goals: a project's own plugins load exactly as Yarn loads them, each kind only when enabled, off by default; every byte they load or fetch pinned and fetched by Bazel; any request not pinned fails the fetch; nothing specific to one plugin.

Non-goals: carrying a plugin's own settings (refused instead); requests a plugin makes only while Yarn fetches or links; plugins in `yarn_run`/`yarn_run_test`; plugins outside the project.

## Decisions

### Local and external, as Yarn decides between a file and a download

Yarn decides between a file and a download by whether the file exists, so the install does: `local` is an entry inside the project whose file is there, `external` one whose file is not, with an http(s) `spec`. The classification is the pinned Yarn's, through `rules_yarn`'s plugin (`rules-yarn-plugins`, run with no project plugin loaded), using Yarn's `parseSyml`, `LEGACY_PLUGINS` and `hashUtils.makeHash`; the reading of `Configuration.find` around them is ours, since Yarn publishes no function listing the plugins a file loads. Each plugin's path in the checkout is watched, existing or not.

Yarn writes a download into the checkout — the pin target's own runs of Yarn there do — so a plugin kept out of version control has a file wherever Yarn has run, and would be local on one machine and external on another. A local plugin whose bytes equal the pinned download of its `spec` is therefore that download, and `external_plugins` loads it too (the repository rule compares the bytes); the pin target pins a local plugin's `spec` when its URL serves exactly the file. A committed plugin whose `spec` serves something else — a moving tag — stays local only.

### Checksums for both kinds

Yarn checks `checksum` only on a download. The install checks it for a local plugin too, with Yarn's function, and refuses a mismatch: a committed plugin that differs from its entry was edited after `yarn plugin import` recorded both. This is stricter than Yarn, so a project Yarn would accept can be refused; the owner asked for checksums honoured, and the default fails closed.

### Refused whatever the attributes

An entry whose path is outside the project: Yarn would load, or download to, a file the install cannot declare — a host path is not hermetic, and the install builds only the project. An entry Yarn could not load. A setting of a loaded project plugin that `.yarnrc.yml` sets (found in the plan, from each project plugin's `configuration`, against Yarn's bundled plugins in `PluginConfiguration.plugins`): the install carries only yarnrc.js's settings, so the plugin would run with its defaults. Carrying them is possible later; refusing is the closed default.

### Plugins in every run that reads the project

`installSettings` lists the project's plugins after `rules_yarn`'s, by their paths in each copy of the staged project, in the file's order, so that `rules_yarn`'s `wrapNetworkRequest` is innermost — it replaces only the real request, and any wrapper a project plugin adds runs around it as it would. The plan, the install, production foci and the hoisted run load them; workspace discovery and the classification do not.

### Pinned requests, through `wrapNetworkRequest`

The preferred mechanism worked, so the fallback (an attribute mapping an environment variable to a pinned URL) was not built.

- **Recording** (`rules-yarn-record`, pin target): in the developer's checkout, with the project's configuration and plugins, the developer's environment, `rules_yarn`'s plugin through `YARN_PLUGINS` and `YARN_IGNORE_PATH` set, Yarn's lockfile-only resolution (`Project.resolveEverything({lockfileOnly: true})`, which runs `reduceDependency` in `preparePackage` as a full install does). The hook makes each request itself through `httpUtils.request` without `jsonResponse`, for the bytes, marked by an `AsyncLocalStorage` so its own request passes through, and records URL and SHA-256. Every request is awaited before the output is written; a failed one fails the pin.
- **Serving** (`rulesYarnRequests`): the hook answers each pinned URL from the file Bazel fetched, passes a request to the loopback registry's origin to Yarn, and refuses any other, writing its URL to a file the driver reads after each run, so a refusal fails the fetch even when the plugin recovers (the Backstage plugin's fallback would).
- **The response** is built from the bytes identically in both: the bytes, or for `jsonResponse` the bytes parsed as got parses its `json` type (empty is `""`), `statusCode` 200 and no headers, which the pin does not record. Only a plain GET without a body or headers of its own is pinned or answered: anything else is not what Bazel's downloader fetches.
- **No registry heuristic**: lockfile-only resolution asks the registry for nothing, so everything recorded is a plugin's (or Yarn's own non-registry) request; in the install the registry is the loopback server, passed through.

### The pin file

Version 1, two optional sections, `plugins` and `requests`, each URL to `{"sha256": <hex>}`, written only when non-empty, so a project without plugins pins exactly as before. The extension creates one `yarn_pinned_file` repository per entry (a new rule in its own file, so the tarball repositories' definitions are unchanged), named from the URL's first 64 safe characters and a hash, a collision refused.

## Risks / Trade-offs

- **Known limit.** A request a plugin makes only while Yarn fetches or links is not recorded, and is refused in the install, naming the URL.
- **Known limit.** A request whose URL depends on the environment differs between the developer's pin and the install, which runs with none: the Backstage plugin pointed elsewhere by `BACKSTAGE_VERSIONS_BASE_URL` when pinned requests its default in the install, and is refused, naming the URL. `install_plugins_test` shows exactly this.
- **Known limit.** Recording runs in the checkout with everything Yarn reads there, the home's and ancestors' rc files included, so another plugin they load can add requests to the pin file; extra entries are fetched, never refused.
- **Known limit.** Files a plugin reads must be listed in `plugin_inputs`: Yarn publishes no way to see what a plugin reads, and one missing fails the install through the plugin's own error.
- **Risk.** The response carries no headers and status 200; a plugin that reads either sees the same in the pin and the install, so a dependence on them shows at pinning.
- **Trade-off.** Checking a local plugin's checksum is stricter than Yarn.
