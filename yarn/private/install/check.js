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

const path = require("node:path").posix;

const SHA512 = /^sha512-[A-Za-z0-9+/]{86}==$/;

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
    this.patches = new Set(input.patches);
    this.errors = [];
    this.pinCommand = `bazel run @${input.installName}//:pin`;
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
        this.errors.push(`yarn.lock entry ${resolution} applies the patch ${inside}, which is not listed in the install's \`patches\``);
      }
    }
  }

  pins(npm) {
    const pins = this.input.pins;
    if (!pins || pins.version !== 1 || !pins.packages || typeof pins.packages !== "object") {
      this.errors.push(`the pin file is not a version 1 pin file; run \`${this.pinCommand}\``);
      return;
    }
    for (const resolution of npm) {
      if (!Object.prototype.hasOwnProperty.call(pins.packages, resolution)) {
        this.errors.push(`yarn.lock entry ${resolution} is not in the pin file; run \`${this.pinCommand}\``);
      }
    }
    for (const [resolution, pin] of Object.entries(pins.packages)) {
      if (!npm.has(resolution)) {
        this.errors.push(`the pin file records ${resolution}, which is not in yarn.lock; run \`${this.pinCommand}\``);
        continue;
      }
      let url = null;
      try {
        url = pin && typeof pin.url === "string" ? new URL(pin.url) : null;
      } catch {
        url = null;
      }
      if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) {
        this.errors.push(`the pin file records ${resolution} without an http or https URL; run \`${this.pinCommand}\``);
      } else if (typeof pin.integrity !== "string" || !SHA512.test(pin.integrity)) {
        this.errors.push(`the pin file records ${resolution} without a SHA-512 integrity; run \`${this.pinCommand}\``);
      }
    }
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
// after `Project.setupWorkspaces`), the root's included: each by its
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
    out.push({path: relative, patterns: workspace.manifest.workspaceDefinitions.map((d) => d.pattern)});
  }
  if (errors.length > 0) return {errors: errors.sort(byString)};
  return {errors: [], workspaces: out.sort((a, b) => byString(a.path, b.path))};
}

// The refusals of the project as Yarn read it (`Project.find`, before any
// resolution). input: {workspaces, patches, pins, build, installName,
// yarnVersion}; metadata: the lockfile's `__metadata`.
function refusals(api, {configuration, project, metadata, input}) {
  return new Checker(api, {configuration, project, metadata, input}).run();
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

module.exports = {npmEntries, patchPathKind, refusals, tarballs, unresolvable, workspaces};
