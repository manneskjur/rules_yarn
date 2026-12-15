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
// It gives Yarn two things:
//
// - `yarn rules-yarn-plan --input <file> --output <file>`: before any
//   install, reads the project as Yarn reads it (`Project.find`, which parses
//   the lockfile and nothing else: no cache, no install state, no network),
//   applies the ruleset's refusals (check.js) and chooses the tarballs to
//   fetch for the configured architectures.
// - `yarn rules-yarn-lockfile --output <file>`: the lockfile's `npm:` entries
//   as Yarn reads them, for the pin target.
// - The `afterAllInstalled` hook: when the configuration sets
//   `rulesYarnLayoutPath`, writes there what the install laid out — every
//   installed package's locator and location as the linker that installed it
//   reports them (`Linker.findPackageLocation`), its executables as Yarn
//   reads them (`Package.bin`), and the dependency links the pnpm linker
//   wrote, read from disk, which is the tree Node.js resolves through.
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
    const {Cache, Configuration, Project, SettingsType, ThrowReport, nodeUtils, structUtils} = yarnRequire("@yarnpkg/core");
    const {npath} = yarnRequire("@yarnpkg/fslib");
    const {parseSyml} = yarnRequire("@yarnpkg/parsers");
    const {patchUtils} = yarnRequire("@yarnpkg/plugin-patch");
    const {NpmSemverFetcher} = yarnRequire("@yarnpkg/plugin-npm");
    const {Option} = yarnRequire("clipanion");

    const api = {Cache, NpmSemverFetcher, parseSyml, patchUtils, structUtils};

    const writeOutput = (file, value) => {
      fs.writeFileSync(file, JSON.stringify({version: OUTPUT_VERSION, ...value}));
    };

    // The project at the command's working directory, read by Yarn, or the
    // reason it cannot be: the lockfile is first held to the ruleset's own
    // policy (check.js, `readLockfile`), since Project.find accepts some
    // lockfiles the install must not.
    async function readProject(context) {
      const configuration = await Configuration.find(context.cwd, context.plugins);
      if (configuration.projectCwd === null) return {errors: ["Yarn finds no project in the install's copy of it"]};
      const text = fs.readFileSync(path.join(npath.fromPortablePath(configuration.projectCwd), "yarn.lock"), "utf8");
      const lockfile = check.readLockfile(api, text);
      if (lockfile.errors.length > 0) return {errors: lockfile.errors};
      let project;
      try {
        ({project} = await Project.find(configuration, context.cwd));
      } catch (e) {
        return {errors: [`Yarn cannot read the project: ${e.message}`]};
      }
      return {errors: [], configuration, project, lockfile};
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
        const {configuration, project, lockfile} = read;
        const architectures = configuration.getSupportedArchitectures();
        const planned = check.plan(api, {configuration, project, lockfile, architectures, input});
        writeOutput(this.output, {...planned, architectures});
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
      const linker = configuration.get("nodeLinker");
      if (linker !== "pnpm") throw new Error(`the install runs the pnpm linker, but Yarn ran ${linker}`);
      const report = new ThrowReport();
      const root = npath.fromPortablePath(project.cwd);
      const relative = (p) => path.relative(root, npath.fromPortablePath(p)).split(path.sep).join("/") || ".";
      const packages = [];
      const sorted = [...project.storedPackages.values()]
        .map((pkg) => [structUtils.stringifyLocator(pkg), pkg])
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      for (const [locator, pkg] of sorted) {
        if (!project.accessibleLocators.has(pkg.locatorHash)) continue;
        const owner = configuration.getLinkers().find((l) => l.supportsPackage(pkg, {project}));
        if (!owner) throw new Error(`no linker of the install's Yarn supports ${locator}`);
        const location = await owner.findPackageLocation(pkg, {project, report});
        packages.push({
          locator,
          devirtualized: structUtils.stringifyLocator(structUtils.isVirtualLocator(pkg) ? structUtils.devirtualizeLocator(pkg) : pkg),
          location: relative(location),
          linkType: pkg.linkType,
          workspace: project.tryWorkspaceByLocator(pkg) !== null,
          disabled: project.disabledLocators.has(pkg.locatorHash),
          bin: Object.fromEntries([...pkg.bin].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
        });
      }

      // The dependency links of the root, each workspace and each package the
      // linker wrote to disk, each a link or refused.
      const links = [];
      const owners = new Map();
      for (const workspace of project.workspaces) owners.set(relative(workspace.cwd), path.join(npath.fromPortablePath(workspace.cwd), "node_modules"));
      for (const pkg of packages) {
        if (pkg.linkType !== "HARD") continue;
        owners.set(pkg.location, path.join(root, path.dirname(pkg.location), "node_modules"));
      }
      for (const [owner, modules] of [...owners].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
        if (!fs.existsSync(modules)) continue;
        const read = (name) => {
          const link = path.join(modules, name);
          if (!fs.lstatSync(link).isSymbolicLink()) {
            throw new Error(`${relative(link)} is not a link, though Yarn's pnpm linker writes a link for every dependency`);
          }
          links.push({owner, name, path: relative(link), target: relative(path.resolve(modules, path.dirname(name), fs.readlinkSync(link)))});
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
      // Each workspace's script names as Yarn read its manifest.
      const scripts = Object.fromEntries(
        project.workspaces
          .map((workspace) => [relative(workspace.cwd), [...workspace.manifest.scripts.keys()].sort()])
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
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
      },
      hooks: {
        // Runs after the linkers, with the project as installed; Yarn does not
        // run it when the install fails.
        async afterAllInstalled(project) {
          const file = project.configuration.get("rulesYarnLayoutPath");
          if (file === null) return;
          writeOutput(npath.fromPortablePath(file), await layoutOf(project));
        },
      },
      commands: [PlanCommand, LockfileCommand],
    };
  },
};
