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
//   `<dir>`, the project's own checkout: Yarn's own discovery (`Project.find`
//   over a configuration of Yarn's defaults rooted there, which expands each
//   manifest's `workspaces`, nested workspaces' included), with each
//   workspace's patterns, from which the repository rule decides what to
//   watch.
// - `yarn rules-yarn-plan --input <file> --output <file>`: before any
//   install, reads the project as Yarn reads it (`Project.find`, which parses
//   the lockfile and nothing else: no cache, no install state, no network),
//   applies the ruleset's refusals (check.js), and resolves it from the
//   lockfile alone (`Project.resolveEverything` with `lockfileOnly`, which
//   neither fetches nor writes) to take the tarballs Yarn fetches for the
//   configured architectures.
// - `yarn rules-yarn-lockfile --output <file>`: the lockfile's `npm:` entries
//   as Yarn reads them, for the pin target.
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

const fs = require("node:fs");
const path = require("node:path");

const check = require("./check.js");

const OUTPUT_VERSION = 1;

module.exports = {
  name: "@rules_yarn/plugin-install",
  OUTPUT_VERSION,
  factory: (yarnRequire) => {
    const {BaseCommand} = yarnRequire("@yarnpkg/cli");
    const {Cache, Configuration, InstallMode, LinkType, Project, SettingsType, ThrowReport, nodeUtils, structUtils} = yarnRequire("@yarnpkg/core");
    const {npath} = yarnRequire("@yarnpkg/fslib");
    const {parseSyml, stringifySyml} = yarnRequire("@yarnpkg/parsers");
    const {patchUtils} = yarnRequire("@yarnpkg/plugin-patch");
    const {NpmSemverFetcher} = yarnRequire("@yarnpkg/plugin-npm");
    const {Option} = yarnRequire("clipanion");

    const api = {Cache, NpmSemverFetcher, parseSyml, patchUtils, structUtils};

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
    // `--project`, through Yarn's published API alone: a configuration of
    // Yarn's defaults rooted at the checkout (`Configuration.create` with an
    // explicit project directory, which reads no rc file and no environment,
    // so the checkout's `.yarnrc.yml` and plugins are never read), and
    // `Project.find`, which roots the project there and runs Yarn's own
    // discovery over it (each manifest's `workspaces` expanded by
    // `Workspace.setup`, nested workspaces included, duplicate names refused).
    // It also reads the checkout's `yarn.lock`, a recorded input of the
    // install already, and nothing else of it.
    class WorkspacesCommand extends BaseCommand {
      static paths = [["rules-yarn-workspaces"]];
      project = Option.String("--project", {required: true});
      output = Option.String("--output", {required: true});

      async execute() {
        const own = await Configuration.find(this.context.cwd, this.context.plugins);
        const projectCwd = npath.toPortablePath(path.resolve(this.project));
        let project;
        try {
          const configuration = Configuration.create(projectCwd, projectCwd, own.plugins);
          ({project} = await Project.find(configuration, projectCwd));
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
        rulesYarnVerifyLinks: {
          description: "Whether rules_yarn's afterAllInstalled hook holds every dependency link on disk to the link Yarn's model of the project gives it, refusing a tree that differs",
          type: SettingsType.BOOLEAN,
          default: true,
        },
      },
      hooks: {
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
      commands: [WorkspacesCommand, PlanCommand, LockfileCommand],
    };
  },
};
