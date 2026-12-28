"use strict";
// What the install refuses before Yarn installs, and which tarballs it
// fetches, decided inside the pinned Yarn by rules_yarn's plugin (plugin.cjs)
// over the project as Yarn reads it.
//
// Installation accepts a lockfile whose entries resolve through `npm:`,
// `patch:` on an `npm:` package, `workspace:`, or `link:` to a directory
// inside the project, written by the selected Yarn
// with the project's compression setting, with a valid pin for every `npm:`
// entry and nothing else pinned. Every other protocol either runs code or
// reaches a host at fetch time (`git:`, `exec:`, tarball URLs, an `npm:` entry
// carrying its own archive URL) or needs sources the install declaration does
// not stage (`file:`, `portal:`). A `link:` installs nothing: Yarn links the
// directory without reading it (the pnpm linker installs one offline when the
// directory is absent), and the link is created at build time from the
// project's sources.
//
// Everything this reads of a resolution, Yarn reads for it, through the API
// Yarn hands its plugins (`api`): the packages are `Project.find`'s, each
// reference is read by `structUtils.parseRange`, a patch by
// `patchUtils.parseLocator`, a tarball's path by
// `NpmSemverFetcher.getLocatorUrl`, the cache key by `Cache.getCacheKey`, and
// which packages are fetched is what Yarn's own lockfile-only resolution
// (`Project.resolveEverything`) leaves enabled for the configured
// architectures. What is left here is the ruleset's own policy; where Yarn
// publishes nothing for a question, the answer here is the ruleset's own
// rule, not a copy of Yarn's code, and says so.

const native = require("node:path");
const path = native.posix;

// What is wrong with `pin`, an entry of the pin file, or null: the install
// refuses an entry this names (`Checker.pins`), and the pin target keeps none
// (pin.cjs, `kept`).
function pinFault(pin) {
  let url = null;
  try {
    url = pin && typeof pin.url === "string" ? new URL(pin.url) : null;
  } catch {
    url = null;
  }
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) return "without an http or https URL";
  if (typeof pin.integrity !== "string" || !SHA512.test(pin.integrity)) return "without a SHA-512 integrity";
  return null;
}

const SHA512 = /^sha512-[A-Za-z0-9+/]{86}==$/;

// How many packages a refusal of the pins names in its first line.
const EXAMPLES = 3;

const byString = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// A project-relative path that stays inside the project, or null.
function insideProject(from, file) {
  if (path.isAbsolute(file)) return null;
  // path.normalize keeps a trailing slash, which would let `link:./` pass as
  // a directory other than the one it names.
  const joined = path.normalize(path.join(from, file)).replace(/\/+$/, "") || ".";
  if (joined === ".." || joined.startsWith("../")) return null;
  return joined;
}

// The ruleset's own reading of a patch path, since Yarn publishes none
// (plugin-patch's `visitPatchPath` is not exported): after the flags, which
// end at the last `!`, a path is Yarn's built-in patch `builtin<name>`, a
// path from the project's root when it starts with `~/`, absolute, or
// relative to the package declaring the patch, which Yarn's exported
// `patchUtils.isParentRequired` tells.
// Each kind but `builtin` gives the path as the lockfile writes it
// (`written`) and the path it names (`path`).
function patchPathKind(api, file) {
  const bare = file.slice(file.lastIndexOf("!") + 1);
  if (api.patchUtils.isParentRequired(file)) return {kind: "relative", path: bare, written: bare};
  if (/^builtin<[^>]+>$/.test(bare)) return {kind: "builtin"};
  if (bare.startsWith("~/")) return {kind: "project", path: bare.slice(2), written: bare};
  return {kind: "absolute", path: bare, written: bare};
}

class Checker {
  constructor(api, {configuration, project, metadata, input}) {
    this.api = api;
    this.configuration = configuration;
    this.project = project;
    this.metadata = metadata;
    this.input = input;
    this.workspaces = new Set([".", ...input.workspaces]);
    this.patches = new Map();
    this.errors = [];
    this.pinCommand = `bazel run @${input.installName}_pin//:pin`;
  }

  // The parsed range of a locator's reference, or null when Yarn cannot read
  // it.
  range(locator) {
    try {
      return this.api.structUtils.parseRange(locator.reference);
    } catch {
      return null;
    }
  }

  // The workspace directory a locator names, or null.
  workspaceOf(locatorText) {
    let locator;
    try {
      locator = this.api.structUtils.tryParseLocator(locatorText);
    } catch {
      // tryParseLocator throws, rather than returning null, for a reference
      // it cannot make (`bad@unknown`).
      return null;
    }
    const range = locator && this.range(locator);
    return range && range.protocol === "workspace:" ? range.selector : null;
  }

  // An npm: reference is acceptable when it carries no archive URL of its own.
  npm(resolution, range) {
    if (range.params && Object.prototype.hasOwnProperty.call(range.params, "__archiveUrl")) {
      this.errors.push(`yarn.lock entry ${resolution} carries its own archive URL, which is not supported: only tarballs at the registry's conventional path can be pinned and served`);
      return false;
    }
    return true;
  }

  // A `link:` is resolved from the workspace its `locator` names, as Yarn's
  // LinkResolver does, and must stay inside the project without containing
  // the workspace that declares it.
  link(resolution, range) {
    const parent = range.params && typeof range.params.locator === "string" ? range.params.locator : null;
    const owner = parent ? this.workspaceOf(parent) : null;
    if (owner === null || !(owner === "." || this.workspaces.has(path.normalize(owner)))) {
      this.errors.push(`yarn.lock entry ${resolution} links a directory but is not declared by a workspace, so the directory it names cannot be placed in the project`);
      return;
    }
    const target = insideProject(owner, range.selector);
    if (target === null) {
      this.errors.push(`yarn.lock entry ${resolution} links ${range.selector}, which leaves the project`);
      return;
    }
    const declaring = path.normalize(owner);
    if (target === "." || target === declaring || declaring.startsWith(`${target}/`)) {
      this.errors.push(`yarn.lock entry ${resolution} links ${target}, which is the workspace that declares it or one of its ancestors`);
      return;
    }
    if (target.split("/").some((segment) => segment === "node_modules" || segment === ".yarn")) {
      this.errors.push(`yarn.lock entry ${resolution} links ${target}, which is under a node_modules or .yarn directory and so cannot be among the project's sources`);
    }
  }

  patch(resolution, pkg) {
    const {structUtils, patchUtils} = this.api;
    let patch;
    try {
      patch = patchUtils.parseLocator(pkg);
    } catch (e) {
      this.errors.push(`yarn.lock entry ${resolution} is a patch Yarn cannot read: ${e.message}`);
      return;
    }
    const sourceRange = this.range(patch.sourceLocator);
    if (!sourceRange || sourceRange.protocol !== "npm:") {
      this.errors.push(`yarn.lock entry ${resolution} patches ${structUtils.stringifyLocator(patch.sourceLocator)}, which is not supported: a patch can only apply to an npm: package`);
      return;
    }
    if (!this.npm(resolution, sourceRange)) return;

    const parent = patch.parentLocator ? structUtils.stringifyLocator(patch.parentLocator) : null;
    for (const file of patch.patchPaths) {
      const read = patchPathKind(this.api, file);
      if (read.kind === "builtin") continue;
      let inside;
      if (read.kind === "project") {
        inside = insideProject(".", read.path);
      } else if (read.kind === "absolute") {
        inside = null;
      } else {
        // A relative patch path is relative to the package that declared it,
        // which has to be a workspace for the file to be part of the project.
        const owner = parent ? this.workspaceOf(parent) : null;
        if (owner === null) {
          this.errors.push(`yarn.lock entry ${resolution} applies the patch ${read.written} relative to ${parent ?? "an unknown package"}, which is not a workspace`);
          continue;
        }
        inside = insideProject(owner, read.path);
      }
      if (inside === null) {
        this.errors.push(`yarn.lock entry ${resolution} applies the patch ${read.written}, which is not inside the project`);
      } else if (!this.patches.has(inside)) {
        this.patches.set(inside, resolution);
      }
    }
  }

  pins(npm) {
    const pins = this.input.pins;
    if (!pins || pins.version !== 1 || !pins.packages || typeof pins.packages !== "object") {
      this.errors.push(`the pin file is not a version 1 pin file; run \`${this.pinCommand}\``);
      return;
    }
    // One refusal for all of them, since one command mends them all: each
    // package that differs, by its name, with why.
    const differ = new Map();
    const at = (resolution) => {
      const split = resolution.lastIndexOf("@npm:");
      const [name, version] = split === -1 ? [resolution, "?"] : [resolution.slice(0, split), resolution.slice(split + "@npm:".length)];
      if (!differ.has(name)) differ.set(name, {locked: [], pinned: [], bad: []});
      return {of: differ.get(name), version};
    };
    for (const resolution of npm) {
      if (Object.prototype.hasOwnProperty.call(pins.packages, resolution)) continue;
      const {of, version} = at(resolution);
      of.locked.push(version);
    }
    for (const [resolution, pin] of Object.entries(pins.packages)) {
      if (!npm.has(resolution)) {
        const {of, version} = at(resolution);
        of.pinned.push(version);
        continue;
      }
      const fault = pinFault(pin);
      if (fault !== null) {
        const {of, version} = at(resolution);
        of.bad.push(`pinned ${version} ${fault}`);
      }
    }
    if (differ.size === 0) return;
    const all = [...differ].sort(([a], [b]) => byString(a, b)).map(([name, {locked, pinned, bad}]) => {
      const why = [...bad];
      if (locked.length > 0) why.push(`locked ${locked.sort(byString).join(" and ")}`);
      if (pinned.length > 0) why.push(`pinned ${pinned.sort(byString).join(" and ")}`);
      if (locked.length > 0 && pinned.length === 0) why.push("not pinned");
      if (pinned.length > 0 && locked.length === 0) why.push("not in yarn.lock");
      return `${name} (${why.join(", ")})`;
    });
    // The first line stands alone: a failed fetch shows no more than that
    // (stage.bzl, `refusal_message`), and prints the rest once.
    const more = all.length > EXAMPLES ? ` and ${all.length - EXAMPLES} more` : "";
    const list = more ? `\n${all.map((one) => `      ${one}`).join("\n")}` : "";
    this.errors.push(`${this.input.pinsFile} does not match yarn.lock. Run \`${this.pinCommand}\`. ${all.length} ${all.length === 1 ? "package differs" : "packages differ"}: ${all.slice(0, EXAMPLES).join(", ")}${more}${list}`);
  }

  run() {
    const {structUtils, Cache} = this.api;
    const cacheKey = this.metadata.cacheKey;
    if (typeof cacheKey !== "string") {
      this.errors.push("yarn.lock's `__metadata.cacheKey` is missing or not a string");
    } else {
      const expected = Cache.getCacheKey(this.configuration).cacheKey;
      if (cacheKey !== expected) {
        this.errors.push(`yarn.lock was written with cache key ${JSON.stringify(cacheKey)}, but the selected Yarn with this project's compressionLevel uses ${expected}`);
      }
    }

    // The workspaces Yarn takes in the install's copy of the project, which
    // holds only the manifests staged from the ones Yarn discovered in the
    // checkout, have to be those same workspaces; the lockfile's are checked
    // against them below.
    const known = this.project.workspaces.map((w) => w.relativeCwd).sort(byString);
    const discovered = [...this.workspaces].sort(byString);
    if (known.join("\n") !== discovered.join("\n")) {
      this.errors.push(`Yarn takes the workspaces ${known.join(", ")} in the install's copy of the project, but ${discovered.join(", ")} in the project itself`);
    }

    const manager = this.project.topLevelWorkspace.manifest.raw.packageManager;
    if (manager !== undefined && typeof manager !== "string") {
      this.errors.push("package.json's `packageManager` is not a string");
    } else if (manager !== undefined) {
      const m = /^([^@]+)@([^+]+)/.exec(manager);
      if (!m || m[1] !== "yarn") {
        this.errors.push(`package.json names ${manager} in \`packageManager\`, which is not Yarn`);
      } else if (m[2] !== this.input.yarnVersion) {
        this.errors.push(`package.json names yarn@${m[2]} in \`packageManager\`, but the install runs Yarn ${this.input.yarnVersion}`);
      }
    }

    const npm = new Set();
    const byIdent = new Map();
    for (const pkg of this.project.originalPackages.values()) {
      const resolution = structUtils.stringifyLocator(pkg);
      const range = this.range(pkg);
      if (!range) {
        this.errors.push(`yarn.lock holds an entry without a recognisable resolution: ${JSON.stringify(resolution)}`);
        continue;
      }
      const ident = structUtils.stringifyIdent(pkg);
      if (!byIdent.has(ident)) byIdent.set(ident, []);
      byIdent.get(ident).push({pkg, resolution, protocol: range.protocol});
      if (range.protocol === "npm:") {
        if (this.npm(resolution, range)) npm.add(resolution);
      } else if (range.protocol === "patch:") {
        this.patch(resolution, pkg);
      } else if (range.protocol === "workspace:") {
        if (!this.workspaces.has(range.selector)) {
          this.errors.push(`yarn.lock resolves workspace ${JSON.stringify(range.selector)} (${resolution}), which is not a workspace of the project`);
        }
      } else if (range.protocol === "link:") {
        this.link(resolution, range);
      } else {
        this.errors.push(`yarn.lock entry ${resolution} resolves through ${range.protocol ? `\`${range.protocol}\`` : "a protocol"} which is not supported; only npm:, patch: on npm: packages, workspace:, and link: inside the project can be installed`);
      }
    }
    this.pins(npm);
    this.builds(byIdent);
    return this.errors;
  }

  // Each name in `build` must be installed from the registry, patched or not,
  // never a workspace or a link: directory, and every locked version of it
  // must depend on node-gyp: the build runs the package's own node-gyp, which
  // Yarn adds to the lockfile when the package's scripts name it.
  builds(byIdent) {
    const build = this.input.build;
    if (!Array.isArray(build)) {
      this.errors.push("the install's `build` is not a list of package names");
      return;
    }
    const seen = new Set();
    for (const name of build) {
      if (seen.has(name)) {
        this.errors.push(`\`build\` names ${name} more than once`);
        continue;
      }
      seen.add(name);
      const entries = byIdent.get(name) ?? [];
      if (entries.length === 0) {
        this.errors.push(`\`build\` names ${name}, which yarn.lock does not install`);
      } else if (entries.some((e) => e.protocol === "workspace:")) {
        this.errors.push(`\`build\` names ${name}, which is a workspace; only installed npm: packages can be built`);
      } else if (entries.some((e) => e.protocol !== "npm:" && e.protocol !== "patch:")) {
        const other = entries.find((e) => e.protocol !== "npm:" && e.protocol !== "patch:");
        this.errors.push(`\`build\` names ${name}, which yarn.lock resolves through ${other.protocol}; only installed npm: packages can be built`);
      } else {
        for (const {pkg, resolution} of entries) {
          const gyp = [...pkg.dependencies.values()].some((d) => this.api.structUtils.stringifyIdent(d) === "node-gyp");
          if (!gyp) this.errors.push(`\`build\` names ${name}, but yarn.lock entry ${resolution} has no node-gyp dependency to build it with`);
        }
      }
    }
  }
}

// The project's workspaces as Yarn discovered them (`project.workspaces`
// after `Project.find`), the root's included: each by its
// directory relative to the project (`.` for the root), with the patterns of
// its own manifest's `workspaces` (`Manifest.workspaceDefinitions`), sorted.
// A workspace outside the project is refused: the install stages and builds
// only the project's own files.
function workspaces(api, project) {
  const errors = [];
  const out = [];
  for (const workspace of project.workspaces) {
    const relative = workspace.relativeCwd;
    if (path.isAbsolute(relative) || relative === ".." || relative.startsWith("../")) {
      errors.push(`Yarn takes ${relative}, outside the project, as a workspace; the install builds only the project's own files`);
      continue;
    }
    out.push({path: relative, patterns: workspace.manifest.workspaceDefinitions.map((d) => d.pattern), scripts: [...workspace.manifest.scripts.keys()].sort(byString)});
  }
  if (errors.length > 0) return {errors: errors.sort(byString)};
  return {errors: [], workspaces: out.sort((a, b) => byString(a.path, b.path))};
}

// The refusals of the project as Yarn read it (`Project.find`, before any
// resolution), as `errors`, and as `patches` the patch files its lockfile
// applies, other than Yarn's built-in ones: each path in the project to an entry
// that applies it. input: {workspaces, pins, pinsFile, build, installName, yarnVersion};
// metadata: the lockfile's `__metadata`.
function refusals(api, {configuration, project, metadata, input}) {
  const checker = new Checker(api, {configuration, project, metadata, input});
  const errors = checker.run();
  return {errors, patches: Object.fromEntries([...checker.patches].sort(([a], [b]) => byString(a, b)))};
}

// Why Yarn's lockfile-only resolution failed: each entry whose conditions
// Yarn cannot evaluate, by name, or else Yarn's own reason.
function unresolvable(api, project, error) {
  const errors = [];
  for (const pkg of project.originalPackages.values()) {
    if (pkg.conditions == null) continue;
    try {
      api.structUtils.isPackageCompatible(pkg, {os: [], cpu: [], libc: []});
    } catch (e) {
      errors.push(`yarn.lock entry ${api.structUtils.stringifyLocator(pkg)} has conditions ${JSON.stringify(pkg.conditions)}, which Yarn cannot read: ${e.message}`);
    }
  }
  return errors.length > 0 ? errors.sort(byString) : [`Yarn cannot resolve the project from its lockfile: ${error.message}`];
}

// The npm: tarballs Yarn fetches for the project, after its lockfile-only
// resolution: what Yarn's fetch step takes (every stored resolution but the
// virtual packages, which are not fetched, and the packages Yarn disabled
// for the configured architectures, `Project.disabledLocators`, which it
// mocks instead), of those the ones the registry serves. With the paths Yarn
// requests each at.
function tarballs(api, project) {
  const {structUtils} = api;
  const errors = [];
  const out = [];
  const paths = {};
  for (const hash of new Set(project.storedResolutions.values())) {
    const pkg = project.storedPackages.get(hash);
    if (pkg === undefined) throw new Error(`Yarn resolved a package it did not store (${hash})`);
    if (structUtils.isVirtualLocator(pkg) || project.disabledLocators.has(hash) || !pkg.reference.startsWith("npm:")) continue;
    const resolution = structUtils.stringifyLocator(pkg);
    let url;
    try {
      url = api.NpmSemverFetcher.getLocatorUrl(pkg);
    } catch (e) {
      errors.push(`yarn.lock entry ${resolution} names no tarball Yarn can fetch: ${e.message}`);
      continue;
    }
    out.push(resolution);
    // Yarn asks for the tarball at this path, and if that fails at the same
    // path with `%2f` spelled `/` (NpmSemverFetcher.fetchFromNetwork, a
    // private method); the loopback server answers both.
    const fallback = url.replace(/%2f/g, "/");
    paths[resolution] = fallback === url ? [url] : [url, fallback];
  }
  return {errors: errors.sort(byString), tarballs: out.sort(byString), paths};
}

// The checksums the lockfile records, as written: each has to begin with the
// key of the install's own cache, which says how the zip it is of was made.
// For a package given a stand-in nothing else in the install would refuse
// another: Yarn is given the stand-in's checksum in its place. For a downloaded
// one Yarn takes a checksum of another key for an older cache's and replaces it
// (Cache.ts, `validateFile`, without `--check-cache`), and gives one without a
// key the lockfile's own (Project.ts, `setupResolutions`): the install refuses
// both only once Yarn has run, and here with a message that says what is wrong.
function checksumErrors(lockfile, cacheKey) {
  const errors = [];
  for (const entry of Object.values(lockfile)) {
    if (typeof entry?.resolution !== "string" || entry.checksum === undefined) continue;
    const {resolution, checksum} = entry;
    if (typeof checksum === "string" && checksum.startsWith(`${cacheKey}/`) && /^[0-9a-f]{128}$/.test(checksum.slice(cacheKey.length + 1)) && !checksum.endsWith("\n")) continue;
    errors.push(`yarn.lock entry ${resolution} has the checksum ${checksum}, which is not one of the cache key ${cacheKey} that the install's Yarn uses`);
  }
  return errors.sort(byString);
}

// Of the tarballs Yarn fetches, `standIns` gives the version of each whose files
// the install itself does not need, and `checksums` what yarn.lock
// records for each, null for none.
// Yarn's pnpm linker takes where packages go from the lockfile, so for any other
// a stand-in does, and the action that unpacks the package checks it.
//
// - `whole`: why every package's files are needed, or null
// - the source of a patch is needed for Yarn to apply it
// - a package named in `build`, for the build Yarn would run for it
// - one without a checksum that Yarn would write one for, which is any but
//   those Yarn holds to be for some platforms only (Project.ts,
//   `conditionalLocators`): Yarn works it out from the files. It counts a
//   package with conditions and peers as such even where one is required
function sources(api, project, {tarballs, build, whole}) {
  const {structUtils} = api;
  const checksums = {};
  const patched = new Set();
  for (const pkg of project.storedPackages.values()) {
    if (structUtils.isVirtualLocator(pkg) || !pkg.reference.startsWith("patch:")) continue;
    patched.add(structUtils.parseLocator(structUtils.parseRange(pkg.reference).source, true).locatorHash);
  }
  const fetched = new Set(tarballs);
  const versions = {};
  for (const pkg of project.storedPackages.values()) {
    const resolution = structUtils.stringifyLocator(pkg);
    if (!fetched.has(resolution)) continue;
    const checksum = project.storedChecksums.get(pkg.locatorHash) ?? null;
    checksums[resolution] = checksum;
    if (whole !== null || patched.has(pkg.locatorHash) || build.includes(structUtils.stringifyIdent(pkg)) || (checksum === null && !project.conditionalLocators.has(pkg.locatorHash))) continue;
    versions[resolution] = pkg.version;
  }
  return {standIns: versions, checksums};
}

// Why an install needs every package's files, or null: Yarn's node-modules
// linker reads them, and so may a plugin's code. `bundled` is
// what the pinned Yarn holds (`PluginConfiguration`), and `own` the name of
// rules_yarn's plugin. The plugins are
// compared and not their names, since one of the project's takes the place of a
// bundled one with its name (Configuration.ts, `activatePlugin`).
function wholeReason({configuration, bundled, own, input}) {
  if (input.hoisted) return "`hoisted` is set, and Yarn's node-modules linker reads every package";
  if (input.production.length > 0) return "`production` is set, and Yarn's node-modules linker reads every package";
  const isBundled = (name, plugin) => {
    const module = bundled.plugins.has(name) ? bundled.modules.get(name) : undefined;
    return module !== undefined && plugin === (module.default ?? module);
  };
  const plugins = [...configuration.plugins].filter(([name, plugin]) => name !== "@@core" && name !== own && !isBundled(name, plugin)).map(([name]) => name);
  // One that takes the name of Yarn's core or of rules_yarn's plugin is not
  // told by that: the install knows which of the project's it had Yarn load.
  if (plugins.length === 0) plugins.push(...input.projectPlugins);
  if (plugins.length > 0) return `Yarn loads the plugin ${plugins.sort(byString).join(", ")}, which may read any package`;
  return null;
}

// The lockfile's npm: entries the pin target pins: each with its ident and
// version, as Yarn reads them, but those carrying their own archive URL.
function npmEntries(api, project) {
  const {structUtils} = api;
  const out = [];
  for (const pkg of project.originalPackages.values()) {
    let range;
    try {
      range = structUtils.parseRange(pkg.reference);
    } catch {
      continue;
    }
    if (range.protocol !== "npm:" || range.source !== null) continue;
    if (range.params && Object.prototype.hasOwnProperty.call(range.params, "__archiveUrl")) continue;
    out.push({resolution: structUtils.stringifyLocator(pkg), ident: structUtils.stringifyIdent(pkg), version: range.selector});
  }
  return out.sort((a, b) => byString(a.resolution, b.resolution));
}

// What is wrong with a file, and where, from the error `e` of a YAML parser,
// with none of the file, which may hold a credential. js-yaml quotes the lines
// around the fault after its `reason`, and in it whatever a reason names, always
// after a `"`, a `!<` or a `: ` (its lib/loader.js). Yarn's parser of the
// Yarn 1 format gives the text it found, and a `location`. Any other error is
// Yarn's or ours about the document as a whole, and quotes nothing.
function yamlFault(e) {
  const at = e.mark ? {line: e.mark.line + 1, column: e.mark.column + 1} : e.location ? e.location.start : null;
  const where = at === null ? "" : ` (${at.line}:${at.column})`;
  if (typeof e.reason === "string") return e.reason.split(/ ?(?:"|!<|: )/)[0] + where;
  return at === null ? e.message : `it does not follow the Yarn 1 format it starts as${where}`;
}

// The plugins the project's `.yarnrc.yml` has Yarn load, each entry of its
// top-level `plugins` taken as `Configuration.find` takes it in Yarn 4.18.0:
// the document as Yarn's `parseSyml` reads it, its `plugins` used only when
// it is a list (a marker or anything else loads nothing); an entry is a path
// or a mapping whose `path` is one, with an optional `spec` and `checksum`;
// one whose `spec` Yarn lists in `LEGACY_PLUGINS` is skipped, as Yarn skips
// it; the path is resolved against the file's directory; a file there is
// loaded as it is, and only a missing one is downloaded from `spec`, which
// must then be an http(s) URL, and checked against `checksum` with Yarn's
// `hashUtils.makeHash` when one is given. That reading of `Configuration.find`
// is ours: Yarn publishes no function that lists the plugins a file loads.
//
// The kinds, which the install's `local_plugins` and `external_plugins`
// enable:
//
// - local: the path is inside the project and the file is there, so Yarn
//   loads that file;
// - external: the path is inside the project and no file is there, so Yarn
//   would download it from `spec`; the install takes the bytes the pin file
//   pins for that URL instead (`downloads`, URL to file).
//
// `spec` and `checksum` are taken as Yarn takes them (`entry?.spec ?? ""`):
// a value that is not a string is kept, so that a missing file whose `spec`
// is not a string cannot be loaded, as Yarn cannot (it calls `match` on it),
// and a `checksum` that is not a string matches no plugin.
//
// Refused whatever the attributes: a path outside the project, which Yarn
// would load from, or download to, a file the install cannot declare; an
// entry Yarn cannot load (no path, a missing file without an http(s) `spec`);
// a directory at the path, which Yarn would load as a module directory the
// install does not take apart; and a `checksum` the plugin's bytes do not
// have. Yarn checks `checksum`
// only on a download; the install checks it for a local plugin too, since a
// committed plugin that differs from the one its entry records was changed
// after `yarn plugin import` wrote both.
//
// input: {text, rcDir, project, exists, directory, read, downloads}: the
// file's text, its directory and the project's, both absolute, whether a
// path exists, whether it is a directory, its bytes, and the pinned download of each external plugin's URL there is one
// for. Returns {errors, plugins: [{path, given, kind, spec, downloadUrl,
// checksum, source}]}, in the file's order: `path` relative to the project,
// `source` absolute. `given` and `spec` are for messages: the entry's path,
// or its number when that is a URL, and its `spec` without the credential it
// may carry. `downloadUrl` is the
// entry's `spec` as it is, for downloading it and comparing it with a pinned
// URL, and never for a message. It and `spec` are "" when the entry has no
// http(s) URL.
function projectPlugins(api, {text, rcDir, project, exists, directory, read, downloads}) {
  let document;
  try {
    document = api.parseSyml(text);
  } catch (e) {
    return {errors: [`.yarnrc.yml cannot be read by Yarn: ${yamlFault(e)}`]};
  }
  const listed = document !== null && typeof document === "object" && Array.isArray(document.plugins) ? document.plugins : [];
  const errors = [];
  const plugins = [];
  for (const [index, entry] of listed.entries()) {
    const mapping = entry !== null && typeof entry === "object" && !Array.isArray(entry);
    const named = typeof entry === "string" ? entry : mapping ? entry.path : undefined;
    const spec = mapping ? (entry.spec ?? "") : "";
    const checksum = mapping ? (entry.checksum ?? "") : "";
    if (api.LEGACY_PLUGINS.has(spec)) continue;
    // Neither the entry nor a `spec` that is no http(s) URL is shown: either
    // may hold a credential in a form redaction does not know.
    if (typeof named !== "string" || named === "") {
      errors.push(`.yarnrc.yml lists a plugin with no path (number ${index + 1} of its \`plugins\`), which Yarn cannot load`);
      continue;
    }
    // Nor is a path that is a URL, as in `- spec:https://...`, which is one
    // string, the space after `spec:` forgotten.
    const given = /^\/\/|:\/\//.test(named) ? `number ${index + 1} of its \`plugins\` (its path is a URL)` : named;
    // The host's own paths: these are its files, and Yarn reads them.
    const source = native.resolve(rcDir, named);
    const relative = native.relative(project, source).split(native.sep).join("/");
    if (relative === "" || relative === ".." || relative.startsWith("../") || native.isAbsolute(relative)) {
      errors.push(`.yarnrc.yml lists the Yarn plugin ${given}, which is outside the project; Yarn would load it from a file the install cannot declare as an input. Keep the plugin inside the project, as \`yarn plugin import\` does under .yarn/plugins`);
      continue;
    }
    const sum = (file) => api.hashUtils.makeHash(read(file));
    const downloadUrl = typeof spec === "string" && /^https?:/.test(spec) ? spec : "";
    const hidden = api.redacted(downloadUrl);
    if (exists(source) && directory(source)) {
      errors.push(`.yarnrc.yml lists the Yarn plugin ${given}, which is a directory; the install loads a plugin only from a file`);
      continue;
    }
    if (exists(source)) {
      if (checksum !== "" && sum(source) !== checksum) {
        errors.push(`the Yarn plugin ${given} does not have the checksum .yarnrc.yml records for it; it changed after it was imported. Import it again, or correct its checksum`);
        continue;
      }
      plugins.push({path: relative, given, kind: "local", spec: hidden, downloadUrl, checksum: String(checksum), source});
      continue;
    }
    if (spec === "") {
      errors.push(`the Yarn plugin ${given} that .yarnrc.yml lists is not in the project, and its entry has no \`spec\` to download it from, so Yarn cannot load it`);
      continue;
    }
    if (typeof spec !== "string") {
      errors.push(`the Yarn plugin ${given} that .yarnrc.yml lists is not in the project, and its \`spec\` is not a URL, so Yarn cannot load it`);
      continue;
    }
    if (downloadUrl === "") {
      errors.push(`the Yarn plugin ${given} that .yarnrc.yml lists is not in the project, and its \`spec\` is not an http(s) URL Yarn downloads it from`);
      continue;
    }
    const download = Object.hasOwn(downloads, spec) ? downloads[spec] : null;
    if (download !== null && checksum !== "" && sum(download) !== checksum) {
      errors.push(`the Yarn plugin ${given} pinned from ${hidden} does not have the checksum .yarnrc.yml records for it`);
      continue;
    }
    plugins.push({path: relative, given, kind: "external", spec: hidden, downloadUrl, checksum: String(checksum), source});
  }
  return {errors, plugins};
}

module.exports = {checksumErrors, npmEntries, patchPathKind, pinFault, projectPlugins, refusals, sources, tarballs, unresolvable, wholeReason, workspaces, yamlFault};
