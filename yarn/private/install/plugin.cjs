"use strict";
// rules_yarn's Yarn plugin: what the install asks of the pinned Yarn, through
// the API Yarn publishes to plugins, run inside that Yarn.
//
// The driver loads it by listing this file under `plugins` in the
// configuration file it writes for each Yarn run (driver.js,
// `installSettings`). Yarn requires a plugin listed by path from that path
// (Configuration.find) and hands its factory a `require` that resolves to the
// running bundle's own modules: `@yarnpkg/core`, `@yarnpkg/fslib`,
// `@yarnpkg/parsers`, `@yarnpkg/cli`, `clipanion` and the bundled
// `@yarnpkg/plugin-*` packages. So every function used here is the one the
// pinned Yarn itself runs, with no copy of it to drift; this file's own
// `require`, Node's, loads the ruleset's policy (check.js).
//
// It gives Yarn these:
//
// - `yarn rules-yarn-workspaces --project <dir> --output <file>`: before
//   anything is staged, the workspaces Yarn takes for the project rooted at
//   `<dir>`, the project's own checkout: Yarn's own discovery
//   (`Project.setupWorkspaces`, which reads each manifest's `workspaces` and
//   expands its globs, nested workspaces' included), with each workspace's
//   patterns, from which the repository rule decides what to watch.
// - `yarn rules-yarn-plan --input <file> --output <file>`: before any
//   install, reads the project as Yarn reads it (`Project.find`, which parses
//   the lockfile and nothing else: no cache, no install state, no network),
//   applies the ruleset's refusals (check.js), and resolves it from the
//   lockfile alone (`Project.resolveEverything` with `lockfileOnly`, which
//   neither fetches nor writes) to take the tarballs Yarn fetches for the
//   configured architectures.
// - `yarn rules-yarn-lockfile --output <file>`: the lockfile's `npm:` entries
//   as Yarn reads them, for the pin target.
// - `yarn rules-yarn-plugins --input <file> --output <file>`: the plugins
//   the project's `.yarnrc.yml` has Yarn load, local or external, with
//   their checksums checked by Yarn's own `hashUtils.makeHash`
//   (check.js, `projectPlugins`), from which the repository rule decides
//   what to stage and watch. Run with no plugin of the project loaded.
// - `yarn rules-yarn-record --output <file>`: for the pin target, in the
//   developer's checkout with the project's own configuration and plugins,
//   Yarn's lockfile-only resolution of the project, recording every network
//   request made meanwhile, by URL, with the SHA-256 of what it returned.
// - The `wrapNetworkRequest` hook, Yarn's published hook around every
//   request made through `httpUtils` (Plugin.ts, `Hooks`): while
//   `rules-yarn-record` runs, it makes each request itself, through
//   `httpUtils.request`, and records it; when the configuration sets
//   `rulesYarnRequests`, it answers each request from the file pinned for
//   its URL, passes one to the install's loopback registry on to Yarn, and
//   refuses any other, writing its URL where the driver reads it.
// - The `afterAllInstalled` hook: when the configuration sets
//   `rulesYarnLayoutPath`, writes there what the install laid out — every
//   installed package's locator and location as the linker that installed it
//   reports them (`Linker.findPackageLocation`), its executables as Yarn
//   reads them (`Package.bin`), each workspace's scripts, and the dependency
//   links the pnpm linker wrote, read from disk, which is the tree Node.js
//   resolves through, each held to the link Yarn's model of the project
//   gives it unless the configuration sets `rulesYarnVerifyLinks` to false.
//
// Every output is written to a file the driver names and has removed first,
// and carries OUTPUT_VERSION, so that the driver can tell an output of this
// plugin from a missing or stale one.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const {AsyncLocalStorage} = require("node:async_hooks");

const check = require("./check.js");

const OUTPUT_VERSION = 1;

// The network requests `rules-yarn-record` records while it runs, or null.
// Kept outside the factory, which Yarn calls again for each configuration it
// makes, so that the command and every instance of the hook share it.
let recorder = null;

// Marks the request the hook makes itself while recording, which the hook
// passes on to Yarn rather than recording again.
const ownRequest = new AsyncLocalStorage();

// The pinned requests a serving configuration names, by file, read once.
const servedBy = new Map();

// What a request through Yarn's `httpUtils` resolves with, made from the
// bytes the URL returned, the same when recorded as when served: the body as
// `requestImpl` gives it, the bytes, or for a request asking for JSON
// (`jsonResponse`) the bytes parsed as got does for its `json` response type,
// an empty body being the empty string; and no headers, which the pin file
// does not record.
function responseOf(bytes, extra) {
  const body = extra.jsonResponse ? (bytes.length === 0 ? "" : JSON.parse(bytes.toString("utf8"))) : bytes;
  return {body, headers: {}, statusCode: 200, statusMessage: "OK"};
}

// Why a request cannot be pinned, or null: only a plain GET, without a body
// or headers of its own, is answered by the bytes its URL returns to anyone,
// which is what Bazel's downloader fetches.
function unpinnable(extra) {
  const method = extra.method || "GET";
  if (method !== "GET") return `it is a ${method} request`;
  if (extra.body !== null && extra.body !== undefined) return "it carries a body";
  const headers = Object.entries(extra.headers || {}).filter(([, v]) => v !== undefined);
  if (headers.length > 0) return `it sends headers of its own (${headers.map(([k]) => k).join(", ")})`;
  return null;
}

const urlOf = (extra) => new URL(String(extra.target)).href;

module.exports = {
  name: "@rules_yarn/plugin-install",
  OUTPUT_VERSION,
  factory: (yarnRequire) => {
    const {BaseCommand} = yarnRequire("@yarnpkg/cli");
    const {Cache, Configuration, InstallMode, LEGACY_PLUGINS, LinkType, Project, SettingsType, ThrowReport, hashUtils, httpUtils, nodeUtils, structUtils} = yarnRequire("@yarnpkg/core");
    const {npath} = yarnRequire("@yarnpkg/fslib");
    const {parseSyml, stringifySyml} = yarnRequire("@yarnpkg/parsers");
    const {patchUtils} = yarnRequire("@yarnpkg/plugin-patch");
    const {NpmSemverFetcher} = yarnRequire("@yarnpkg/plugin-npm");
    const {Option} = yarnRequire("clipanion");

    const api = {Cache, LEGACY_PLUGINS, NpmSemverFetcher, hashUtils, parseSyml, patchUtils, structUtils};

    const writeOutput = (file, value) => {
      fs.writeFileSync(file, JSON.stringify({version: OUTPUT_VERSION, ...value}));
    };

    // The project at the command's working directory, read by Yarn, or the
    // reasons it cannot be, with the lockfile's `__metadata` (whose cache key
    // Yarn does not keep). Yarn reads a lockfile without `__metadata` as one
    // without packages, and sets `lockfileLastVersion` to -1 when it is a
    // Yarn 1 lockfile and leaves it null otherwise; both are refused.
    async function readProject(context) {
      const configuration = await Configuration.find(context.cwd, context.plugins);
      if (configuration.projectCwd === null) return {errors: ["Yarn finds no project in the install's copy of it"]};
      const lockfile = path.join(npath.fromPortablePath(configuration.projectCwd), "yarn.lock");
      if (!fs.existsSync(lockfile)) return {errors: ["the project has no yarn.lock"]};
      let project;
      try {
        ({project} = await Project.find(configuration, context.cwd));
      } catch (e) {
        return {errors: await unreadable(configuration, context.cwd, lockfile, e)};
      }
      if (project.lockfileLastVersion === -1) return {errors: ["yarn.lock is a Yarn 1 lockfile; only lockfiles written by Yarn 2 or later can be installed"]};
      if (project.lockfileLastVersion === null) return {errors: ["yarn.lock has no __metadata block; it was not written by Yarn 2 or later"]};
      const metadata = parseSyml(fs.readFileSync(lockfile, "utf8")).__metadata;
      return {errors: [], configuration, project, metadata};
    }

    // Why Project.find failed. It stops at the first entry it cannot read, so
    // each entry is read by it alone, with the lockfile's `__metadata`, in a
    // lockfile written in its place (the command runs in a copy of the
    // project) and put back after; each entry Yarn refuses is named. A
    // lockfile Yarn cannot parse, or one whose entries Yarn reads alone, gives
    // Yarn's reason.
    async function unreadable(configuration, cwd, lockfile, error) {
      const text = fs.readFileSync(lockfile, "utf8");
      let root;
      try {
        root = parseSyml(text);
      } catch {
        return [`yarn.lock cannot be read by Yarn: ${error.message}`];
      }
      const errors = [];
      if (root !== null && typeof root === "object" && Object.hasOwn(root, "__metadata")) {
        try {
          for (const key of Object.keys(root).filter((k) => k !== "__metadata").sort()) {
            fs.writeFileSync(lockfile, stringifySyml({__metadata: root.__metadata, [key]: root[key]}));
            try {
              await Project.find(configuration, cwd);
            } catch (e) {
              errors.push(`yarn.lock entry ${JSON.stringify(key)} cannot be read by Yarn: ${e.message}`);
            }
          }
        } finally {
          fs.writeFileSync(lockfile, text);
        }
      }
      return errors.length > 0 ? errors : [`Yarn cannot read the project: ${error.message}`];
    }

    // The settings of the project's own plugins that its `.yarnrc.yml` sets,
    // each refused: the install carries only the settings yarnrc.js names,
    // so such a plugin would run with its defaults, not the project's. A
    // project plugin is one the configuration loaded that is neither
    // bundled with Yarn (`PluginConfiguration.plugins`) nor this one; the
    // settings it defines are its `configuration`, as `activatePlugin`
    // imports them.
    function unCarriedPluginSettings(configuration, pluginConfiguration, yarnrc) {
      if (yarnrc === null || yarnrc === undefined) return [];
      const document = parseSyml(fs.readFileSync(yarnrc, "utf8"));
      const keys = new Set(Object.keys(document || {}));
      if (document && typeof document.onConflict === "string" && document.value && typeof document.value === "object") {
        for (const key of Object.keys(document.value)) keys.add(key);
      }
      const errors = [];
      for (const [name, plugin] of configuration.plugins) {
        if (name === "@@core" || name === module.exports.name || pluginConfiguration.plugins.has(name)) continue;
        for (const key of Object.keys((plugin && plugin.configuration) || {}).sort()) {
          if (keys.has(key)) errors.push(`.yarnrc.yml sets ${key}, a setting of the Yarn plugin ${name}, which the install does not carry; the plugin would run without it`);
        }
      }
      return errors;
    }

    class PluginsCommand extends BaseCommand {
      static paths = [["rules-yarn-plugins"]];
      input = Option.String("--input", {required: true});
      output = Option.String("--output", {required: true});

      async execute() {
        const input = JSON.parse(fs.readFileSync(this.input, "utf8"));
        if (input.rc === null) {
          writeOutput(this.output, {errors: [], plugins: []});
          return 0;
        }
        writeOutput(this.output, check.projectPlugins(api, {
          text: fs.readFileSync(input.rc, "utf8"),
          rcDir: path.dirname(input.rc),
          project: input.project,
          exists: (file) => fs.existsSync(file),
          read: (file) => fs.readFileSync(file),
          downloads: input.downloads,
        }));
        return 0;
      }
    }

    // The requests the project's plugins make while Yarn resolves the
    // project from its lockfile, which is where a plugin's `reduceDependency`
    // runs, recorded by the hook. Every request is awaited before the output
    // is written; one that failed, or could not be pinned, is an error.
    class RecordCommand extends BaseCommand {
      static paths = [["rules-yarn-record"]];
      output = Option.String("--output", {required: true});

      async execute() {
        recorder = {requests: new Map(), pending: [], errors: []};
        const read = await readProject(this.context);
        const errors = [...read.errors];
        if (errors.length === 0) {
          try {
            await read.project.resolveEverything({lockfileOnly: true, report: new ThrowReport()});
          } catch (e) {
            errors.push(`Yarn cannot resolve the project from its lockfile: ${e.message}`);
          }
        }
        await Promise.allSettled(recorder.pending);
        errors.push(...recorder.errors);
        const requests = Object.fromEntries([...recorder.requests].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
        recorder = null;
        writeOutput(this.output, errors.length > 0 ? {errors} : {errors: [], requests});
        return 0;
      }
    }

    // A request made while recording: made here, through Yarn's own
    // `httpUtils.request` with the configuration it was made with, for the
    // bytes themselves, and recorded with their SHA-256.
    async function record(extra) {
      const url = urlOf(extra);
      const why = unpinnable(extra);
      if (why !== null) {
        recorder.errors.push(`a request to ${url} was made while Yarn resolved the project, and cannot be pinned: ${why}`);
        throw new Error(`rules_yarn cannot pin the request to ${url}: ${why}`);
      }
      let response;
      try {
        response = await ownRequest.run(true, () => httpUtils.request(url, null, {configuration: extra.configuration}));
      } catch (e) {
        recorder.errors.push(`a request to ${url} was made while Yarn resolved the project, and failed: ${e.message}`);
        throw e;
      }
      const bytes = Buffer.isBuffer(response.body) ? response.body : Buffer.from(response.body);
      recorder.requests.set(url, {sha256: crypto.createHash("sha256").update(bytes).digest("hex")});
      return responseOf(bytes, extra);
    }

    // A request in a serving configuration: `file` holds {loopback, served,
    // refused}, the loopback registry's origin or null, the file pinned for
    // each URL, and where to write the URL of a request that is refused.
    async function serve(file, extra, executor) {
      if (!servedBy.has(file)) servedBy.set(file, JSON.parse(fs.readFileSync(file, "utf8")));
      const {loopback, served, refused} = servedBy.get(file);
      const url = urlOf(extra);
      if (loopback !== null && new URL(url).origin === loopback) return executor();
      const why = unpinnable(extra);
      if (why === null && Object.hasOwn(served, url)) return responseOf(fs.readFileSync(served[url]), extra);
      fs.appendFileSync(refused, `${url}\n`);
      throw new Error(`rules_yarn refused the request to ${url}: ${why ?? "the pin file records no such request"}`);
    }

    class PlanCommand extends BaseCommand {
      static paths = [["rules-yarn-plan"]];
      input = Option.String("--input", {required: true});
      output = Option.String("--output", {required: true});

      async execute() {
        const input = JSON.parse(fs.readFileSync(this.input, "utf8"));
        const read = await readProject(this.context);
        if (read.errors.length > 0) {
          writeOutput(this.output, {errors: read.errors});
          return 0;
        }
        const {configuration, project, metadata} = read;
        const errors = check.refusals(api, {configuration, project, metadata, input});
        errors.push(...unCarriedPluginSettings(configuration, this.context.plugins, input.yarnrc));
        let fetched = null;
        try {
          await project.resolveEverything({lockfileOnly: true, report: new ThrowReport()});
          fetched = check.tarballs(api, project);
          errors.push(...fetched.errors);
        } catch (e) {
          errors.push(...check.unresolvable(api, project, e));
        }
        writeOutput(this.output, errors.length > 0 ? {errors} : {errors: [], tarballs: fetched.tarballs, paths: fetched.paths});
        return 0;
      }
    }

    // The project's workspaces, discovered by Yarn in the checkout at
    // `--project`. The configuration is the command's own, read where it
    // runs, in a scratch directory holding only the install's settings: the
    // checkout's configuration and lockfile are not read, and the project is
    // rooted at `--project` itself, not where Yarn would look for one.
    class WorkspacesCommand extends BaseCommand {
      static paths = [["rules-yarn-workspaces"]];
      project = Option.String("--project", {required: true});
      output = Option.String("--output", {required: true});

      async execute() {
        const configuration = await Configuration.find(this.context.cwd, this.context.plugins);
        let project;
        try {
          project = new Project(npath.toPortablePath(path.resolve(this.project)), {configuration});
          await project.setupWorkspaces();
        } catch (e) {
          writeOutput(this.output, {errors: [`Yarn cannot read the project's workspaces: ${e.message}`]});
          return 0;
        }
        writeOutput(this.output, check.workspaces(api, project));
        return 0;
      }
    }

    class LockfileCommand extends BaseCommand {
      static paths = [["rules-yarn-lockfile"]];
      output = Option.String("--output", {required: true});

      async execute() {
        const read = await readProject(this.context);
        writeOutput(this.output, read.errors.length > 0 ? {errors: read.errors} : {errors: [], npm: check.npmEntries(api, read.project)});
        return 0;
      }
    }

    // The installed layout. The install runs the pnpm linker only
    // (driver.js), whose output this reads: a package Yarn installs is at the
    // location its linker reports, and the links giving it its dependencies
    // are in `node_modules` beside it — in the directory above the location,
    // `node_modules/.store/<slug>/node_modules` for the store location
    // `node_modules/.store/<slug>/package` — and in each workspace's own
    // `node_modules`. A package Yarn resolved but did not install, the
    // non-virtual original of a package with peer dependencies, is not in
    // `Project.accessibleLocators` and has no location.
    async function layoutOf(project) {
      const configuration = project.configuration;
      const verifyLinks = configuration.get("rulesYarnVerifyLinks");
      if (typeof verifyLinks !== "boolean") throw new Error(`rulesYarnVerifyLinks is ${JSON.stringify(verifyLinks)}, neither true nor false`);
      const linker = configuration.get("nodeLinker");
      if (linker !== "pnpm") throw new Error(`the install runs the pnpm linker, but Yarn ran ${linker}`);
      const report = new ThrowReport();
      const root = npath.fromPortablePath(project.cwd);
      const relative = (p) => path.relative(root, p).split(path.sep).join("/") || ".";
      const byText = ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0);

      // Each installed package's location, from the linker that installed it.
      const accessible = [...project.accessibleLocators].map((hash) => {
        const pkg = project.storedPackages.get(hash);
        if (pkg === undefined) throw new Error(`Yarn installed a package it did not store (${hash})`);
        return [structUtils.stringifyLocator(pkg), pkg];
      }).sort(byText);
      const locations = new Map();
      const packages = [];
      for (const [locator, pkg] of accessible) {
        const owner = configuration.getLinkers().find((l) => l.supportsPackage(pkg, {project}));
        if (!owner) throw new Error(`no linker of the install's Yarn supports ${locator}`);
        const location = npath.fromPortablePath(await owner.findPackageLocation(pkg, {project, report}));
        locations.set(pkg.locatorHash, location);
        packages.push({
          locator,
          devirtualized: structUtils.stringifyLocator(structUtils.isVirtualLocator(pkg) ? structUtils.devirtualizeLocator(pkg) : pkg),
          location: relative(location),
          linkType: pkg.linkType,
          workspace: project.tryWorkspaceByLocator(pkg) !== null,
          disabled: project.disabledLocators.has(pkg.locatorHash),
          bin: Object.fromEntries([...pkg.bin].sort(byText)),
        });
      }
      const locationOf = (pkg) => {
        const location = locations.get(pkg.locatorHash);
        if (location === undefined) throw new Error(`${structUtils.stringifyLocator(pkg)} is a dependency Yarn did not install`);
        return location;
      };

      // The `node_modules` a workspace or a HARD package has for its
      // dependencies (a `link:` directory has none, and a workspace's peer
      // instance shares its workspace's), and, unless the check is turned
      // off, the dependency links Yarn's model of the project gives the pnpm
      // linker for it (`Project.linkEverything`): one per dependency, named
      // as the dependency is declared, to where the package it resolves to is
      // installed — a workspace's peer instance devirtualized, as the linker
      // places it — and, for a package that is not a workspace and does not
      // depend on its own name, one to itself. Those three placements (links
      // beside the store directory, the self-link, the peer instance sharing
      // its workspace's links) are the pnpm linker's conventions, read in
      // Yarn 4.18.0, not anything Yarn publishes (design.md, "The link
      // check is switchable").
      const owners = [];
      for (const [, pkg] of accessible) {
        const isWorkspace = project.tryWorkspaceByLocator(pkg) !== null;
        if (isWorkspace ? structUtils.isVirtualLocator(pkg) : pkg.linkType !== LinkType.HARD) continue;
        const location = locationOf(pkg);
        const modules = isWorkspace ? path.join(location, "node_modules") : path.join(path.dirname(location), "node_modules");
        if (!verifyLinks) {
          owners.push([relative(location), modules, null]);
          continue;
        }
        const expected = new Map();
        let self = false;
        for (const descriptor of pkg.dependencies.values()) {
          const hash = project.storedResolutions.get(descriptor.descriptorHash);
          const dependency = hash === undefined ? undefined : project.storedPackages.get(hash);
          if (dependency === undefined) throw new Error(`Yarn resolved no package for ${structUtils.stringifyDescriptor(descriptor)}, a dependency of ${structUtils.stringifyLocator(pkg)}`);
          if (descriptor.identHash === pkg.identHash) self = true;
          const placed = structUtils.isVirtualLocator(dependency) && project.tryWorkspaceByLocator(dependency) !== null ? structUtils.devirtualizeLocator(dependency) : dependency;
          expected.set(structUtils.stringifyIdent(descriptor), locationOf(placed));
        }
        if (!self && !isWorkspace) expected.set(structUtils.stringifyIdent(pkg), location);
        owners.push([relative(location), modules, expected]);
      }

      // Every link on disk, each held to the one Yarn's model gives: a link
      // missing, pointing elsewhere, or not Yarn's, is refused, so the layout
      // reports the tree Node.js resolves through only when it is Yarn's.
      // With the check off, every link on disk is reported as it is; an
      // entry that is not a link is refused either way, since the layout
      // could not carry it.
      const links = [];
      const wrong = [];
      for (const [owner, modules, expected] of owners.sort(byText)) {
        const onDisk = new Map();
        if (fs.existsSync(modules)) {
          const read = (name) => {
            const link = path.join(modules, name);
            onDisk.set(name, fs.lstatSync(link).isSymbolicLink() ? path.resolve(path.dirname(link), fs.readlinkSync(link)) : null);
          };
          // Names starting with `.` are the linker's own (`.store`, `.bin`).
          for (const name of fs.readdirSync(modules).filter((n) => !n.startsWith(".")).sort()) {
            if (!name.startsWith("@")) {
              read(name);
              continue;
            }
            for (const scoped of fs.readdirSync(path.join(modules, name)).sort()) read(`${name}/${scoped}`);
          }
        }
        if (expected === null) {
          for (const [name, have] of [...onDisk].sort(byText)) {
            const link = relative(path.join(modules, name));
            if (have === null) wrong.push(`${link} is not a link, so the layout cannot carry it`);
            else links.push({owner, name, path: link, target: relative(have)});
          }
          continue;
        }
        for (const name of [...new Set([...expected.keys(), ...onDisk.keys()])].sort()) {
          const link = relative(path.join(modules, name));
          const want = expected.get(name);
          const have = onDisk.get(name);
          if (want === undefined) {
            wrong.push(`${link} is on disk, but Yarn gives ${owner} no dependency ${name}`);
          } else if (have === undefined) {
            wrong.push(`${link} is missing, though Yarn links ${owner}'s dependency ${name} to ${relative(want)}`);
          } else if (have === null) {
            wrong.push(`${link} is not a link, though Yarn links ${owner}'s dependency ${name} to ${relative(want)}`);
          } else if (have !== want) {
            wrong.push(`${link} links to ${relative(have)}, though Yarn links ${owner}'s dependency ${name} to ${relative(want)}`);
          } else {
            links.push({owner, name, path: link, target: relative(have)});
          }
        }
      }
      if (wrong.length > 0) throw new Error(`the installed tree is not the one Yarn laid out:\n${wrong.join("\n")}`);

      // Each workspace's script names as Yarn read its manifest.
      const scripts = Object.fromEntries(
        project.workspaces
          .map((workspace) => [relative(npath.fromPortablePath(workspace.cwd)), [...workspace.manifest.scripts.keys()].sort()])
          .sort(byText),
      );
      return {
        architecture: nodeUtils.getArchitecture(),
        architectures: configuration.getSupportedArchitectures(),
        packages,
        links,
        scripts,
      };
    }

    return {
      configuration: {
        rulesYarnLayoutPath: {
          description: "Where rules_yarn's afterAllInstalled hook writes the installed layout, as JSON; unset, nothing is written",
          type: SettingsType.ABSOLUTE_PATH,
          default: null,
        },
        rulesYarnRequests: {
          description: "A file naming the file pinned for each URL rules_yarn's wrapNetworkRequest hook answers, the loopback registry it passes requests on to, and where it writes the URL of each request it refuses; unset, the hook passes every request on",
          type: SettingsType.ABSOLUTE_PATH,
          default: null,
        },
        rulesYarnVerifyLinks: {
          description: "Whether rules_yarn's afterAllInstalled hook holds every dependency link on disk to the link Yarn's model of the project gives it, refusing a tree that differs",
          type: SettingsType.BOOLEAN,
          default: true,
        },
      },
      hooks: {
        // Around every request made through `httpUtils`, after any
        // per-request wrapper: the recorder's or the configuration's. Its
        // own request, while recording, is passed on.
        async wrapNetworkRequest(executor, extra) {
          if (ownRequest.getStore() === true) return executor;
          if (recorder !== null) {
            return () => {
              const made = record(extra);
              recorder.pending.push(made);
              return made;
            };
          }
          const file = extra.configuration.get("rulesYarnRequests");
          if (file === null) return executor;
          return () => serve(npath.fromPortablePath(file), extra, executor);
        },
        // Runs after the linkers, with the project as installed; Yarn does not
        // run it when the install fails.
        async afterAllInstalled(project, options) {
          const file = project.configuration.get("rulesYarnLayoutPath");
          if (file === null) return;
          // Only an install that links reports a layout: the default mode,
          // and `skip-build`, which links without running builds. Any other
          // mode (`update-lockfile` writes the lockfile and links nothing) is
          // refused, so no unlinked tree is reported.
          const mode = options && options.mode;
          if (mode !== undefined && mode !== null && mode !== InstallMode.SkipBuild) {
            throw new Error(`rules_yarn's layout is taken only from an install that links, not one in mode ${mode}`);
          }
          writeOutput(npath.fromPortablePath(file), await layoutOf(project));
        },
      },
      commands: [WorkspacesCommand, PlanCommand, LockfileCommand, PluginsCommand, RecordCommand],
    };
  },
};
