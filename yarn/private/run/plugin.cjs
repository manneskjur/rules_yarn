"use strict";
// rules_yarn's run plugin: runs a workspace's package.json script through the
// pinned Yarn's own script API against the node_modules tree the install laid
// out, with no install state.
//
// The run driver lists this file under `plugins` in the home folder's
// configuration it writes for the run (driver.js), and sets `nodeLinker` to
// LINKER. Yarn requires a plugin listed by path from that path
// (Configuration.find) and hands its factory a `require` that resolves to the
// running bundle's own modules, so every function used here is the one the
// pinned Yarn runs. It gives Yarn two things, both through API Yarn publishes
// to plugins (design.md of the published-run change):
//
// - A linker, `Plugin.linkers` (Plugin.ts, Yarn 4.18.0; the `Linker`
//   interface is exported from @yarnpkg/core, index.ts), selected by
//   `nodeLinker: rules-yarn-tree`. Yarn asks a linker where each package is
//   (`findPackageLocation`) when it runs a script: for the environment and
//   for the binaries a workspace can call (scriptUtils.makeScriptEnv,
//   getPackageAccessibleBinaries). The pnpm linker answers that only from its
//   record in `.yarn/install-state.gz`, which only an install writes and
//   which is Yarn's private format. This linker answers from the tree on
//   disk instead, the documented output a linker leaves for Node.js: a
//   workspace is at its directory; any other package at the target of the
//   link the pnpm linker wrote for it beside a package that depends on it,
//   walking Yarn's resolved dependency graph (`Package.dependencies` through
//   `project.storedResolutions`) out from the workspaces. It never installs:
//   it refuses in Yarn's `validateProject` hook, before anything is
//   resolved or fetched.
// - A command, `yarn rules-yarn-run <workspace> <script> [args...]`, run
//   in the workspace's directory: it reads the project (`Project.find`),
//   resolves it from the lockfile alone (`Project.resolveEverything` with
//   `lockfileOnly`, which neither fetches nor writes) and runs the script
//   with `scriptUtils.executeWorkspaceScript`, the function `yarn run` itself
//   ends in for a workspace's script. It does not restore or write an install
//   state; a `yarn` a script runs does, as `yarn run` always does, at the
//   run's `installStatePath`.

const fs = require("node:fs");
const path = require("node:path");

// The `nodeLinker` value that selects this plugin's linker. A script that
// reads Yarn's configuration sees it (the README says so).
const LINKER = "rules-yarn-tree";

// The setting that says the run's project has only the workspaces its own
// reaches (`reached_workspaces_only`): the directory of that project, and the
// file to list each command refused for that in, which fails the run
// (driver.js). Both are null otherwise. The directory tells the run's project
// from one a script makes (isRunsProject).
const REACHED_ONLY = "rulesYarnReachedWorkspacesOnly";

// The commands of Yarn 4.18.0 that look for workspaces through the whole
// project, by their path, each with whether the command given does.
const all = (command) => command.all;
const always = () => true;
const WHOLE_PROJECT = new Map([
  ["constraints", always],
  ["constraints query", always],
  ["constraints source", always],
  ["dedupe", always],
  ["explain peer-requirements", always],
  ["info", all],
  ["npm audit", all],
  ["version", all],
  ["version apply", all],
  ["version check", always],
  ["why", always],
  // With --recursive too: it looks in every workspace for a script with a colon
  // in its name, passing over all of them if it finds none, and it follows
  // dependencies by name, whatever `resolutions` puts in their place.
  ["workspaces foreach", always],
  ["workspaces list", always],
]);

const REFUSING = Symbol.for("@rules_yarn/plugin-run refuses whole-project commands");

// Whether the project at `cwd` is the run's own, at `own`, or a copy of it, as a
// script may make to leave the original as it was: one with the root manifest or
// the lockfile of the run's. By the directory's identity, not its name, which
// may lead there through a link or in another letter case.
function isRunsProject(cwd, own) {
  const [a, b] = [cwd, own].map((directory) => fs.statSync(directory));
  if (a.dev === b.dev && a.ino === b.ino) return true;
  return ["package.json", "yarn.lock"].some((name) => {
    const [x, y] = [cwd, own].map((directory) => path.join(directory, name));
    return fs.existsSync(x) && fs.existsSync(y) && fs.readFileSync(x).equals(fs.readFileSync(y));
  });
}

// Has Yarn refuse each of those commands where the project has only the
// workspaces the run's own reaches (REACHED_ONLY). Yarn finds nothing wrong
// with such a project, so the command would pass over the others in silence.
//
// Yarn has no hook before a command. Its command line runs each one, those
// another command runs included, through clipanion's
// `Command.validateAndExecute` (clipanion's Cli.run; BaseCommand.ts and
// lib.ts, `run`, Yarn 4.18.0), which clipanion exports and Yarn hands to
// plugins, so that is what is wrapped, once for the process: Yarn makes this
// plugin again for each configuration. tests/run/plugin_test.js runs each
// command listed.
function refuseWholeProjectCommands({Command, Configuration, UsageError, npath}) {
  const run = Command.prototype.validateAndExecute;
  if (run[REFUSING]) return;
  Command.prototype.validateAndExecute = async function () {
    // By the paths the command declares: clipanion's own help command, which
    // `--help` runs, has the path of the one it describes, and declares none.
    const name = (this.constructor.paths ?? []).map((words) => words.join(" ")).find((words) => WHOLE_PROJECT.has(words));
    if (name !== undefined && WHOLE_PROJECT.get(name)(this)) {
      const configuration = await Configuration.find(this.context.cwd, this.context.plugins);
      const project = configuration.get(REACHED_ONLY).get("project");
      if (project !== null && configuration.projectCwd !== null && isRunsProject(npath.fromPortablePath(configuration.projectCwd), npath.fromPortablePath(project))) {
        fs.appendFileSync(npath.fromPortablePath(configuration.get(REACHED_ONLY).get("refusals")), `yarn ${name}\n`);
        throw new UsageError(`\`yarn ${name}\` looks for workspaces through the whole project, and this run has only those its own reaches, so it would pass over the others; take \`reached_workspaces_only\` off the rule that runs this script, and the run has them all`);
      }
    }
    return await run.call(this);
  };
  Command.prototype.validateAndExecute[REFUSING] = true;
}

module.exports = {
  name: "@rules_yarn/plugin-run",
  LINKER,
  REACHED_ONLY,
  factory: (yarnRequire) => {
    const {BaseCommand} = yarnRequire("@yarnpkg/cli");
    const {Configuration, LinkType, MessageName, Project, SettingsType, ThrowReport, scriptUtils, structUtils} = yarnRequire("@yarnpkg/core");
    const {Filename, npath, ppath, xfs} = yarnRequire("@yarnpkg/fslib");
    const {Command, Option, UsageError} = yarnRequire("clipanion");

    refuseWholeProjectCommands({Command, Configuration, UsageError, npath});

    // Why Yarn cannot install while the plugin is loaded.
    const NO_INSTALL = "rules_yarn's run plugin is loaded, so Yarn cannot install here: a package-script run uses the tree yarn.install laid out, as it is";

    // The directory where the pnpm linker writes the links that give the
    // package at `location` its dependencies, or null for a package it gives
    // none: a workspace's own `node_modules`, which a peer instance of the
    // workspace shares; `<store>/<slug>/node_modules` for a store package,
    // which the install puts there too, by its name, or, one whose name is
    // another package's there, where the linker puts them all, at
    // `<store>/<slug>/package` (../install/layout.js, `namePackages`); and
    // none for a `link:` directory (PnpmLinker.ts, `installPackageSoft` and
    // `getPackagePaths`, Yarn 4.18.0). Nothing above that directory is
    // looked at: a package that does not find a dependency where its links
    // are does not get the one some other package links, which in a run's
    // tree, where a workspace the run does not reach has no `node_modules`,
    // would be another package's copy.
    function linksOf(project, pkg, location) {
      if (project.tryWorkspaceByLocator(pkg) !== null) return ppath.join(location, Filename.nodeModules);
      if (pkg.linkType !== LinkType.HARD) return null;
      const named = `/${Filename.nodeModules}/${structUtils.stringifyIdent(pkg)}`;
      const directory = location.endsWith(named) ? location.slice(0, -named.length) : ppath.dirname(location);
      return ppath.join(directory, Filename.nodeModules);
    }

    // A location in the project's store by its path in the project, as every other
    // is: on Windows a link's target is absolute, and one between two
    // packages names the store where Bazel keeps it, which is where the
    // project's own `node_modules/.store` leads.
    function inStore(project, location) {
      const store = ppath.join(project.cwd, Filename.nodeModules, ".store");
      if (ppath.contains(store, location) !== null || !xfs.existsSync(store) || !xfs.existsSync(location)) return location;
      const within = ppath.contains(xfs.realpathSync(store), xfs.realpathSync(location));
      return within === null ? location : ppath.join(store, within);
    }

    // Where the link named `name` in `modules` leads: its target, resolved
    // once and not followed further, which is the location Yarn records for
    // the package (the tree's links lead to a package's place in the store,
    // a workspace's directory or a `link:` directory, none of them real
    // paths). An entry that is not a link is not one the pnpm linker writes,
    // and a link whose target is not on disk leads nowhere: both, and no
    // entry at all, give null.
    function linkTarget(project, modules, name) {
      const entry = ppath.join(modules, name);
      let stat = null;
      try {
        stat = xfs.lstatSync(entry);
      } catch {
        return null;
      }
      if (!stat.isSymbolicLink()) return null;
      const location = inStore(project, ppath.resolve(ppath.dirname(entry), xfs.readlinkSync(entry)));
      return xfs.existsSync(location) ? location : null;
    }

    // The tree of one project, walked breadth first from its workspaces,
    // only as far as a question needs: `locate` stops at the package it is
    // asked for, and `locatorAt` walks it all, once. Each package is
    // recorded at the first location the walk finds it, in a fixed order
    // (the workspaces in `project.workspaces` order, then each package's
    // dependencies in their order), so the answer does not depend on which
    // question came first. Plugin factories run once per configuration and
    // Yarn makes a new linker for each question (`Configuration.getLinkers`),
    // so the walk is kept per project here, not on the linker. `project` is
    // resolved: the one Yarn asks about, or its stand-in (`resolved`).
    class Tree {
      constructor(project) {
        this.project = project;
        this.locations = new Map();
        this.queue = [];
        this.next = 0;
        this.byLocation = null;
        for (const workspace of project.workspaces) this.record(workspace.anchoredLocator.locatorHash, workspace.cwd);
      }

      record(locatorHash, location) {
        this.locations.set(locatorHash, location);
        this.queue.push(locatorHash);
      }

      // Visits the next package of the walk: each dependency it declares is
      // at the target of its link among the package's links, by its declared
      // name, an alias's included (an `npm:` alias is linked under its own
      // name), and a workspace's at the workspace's directory, to which its
      // link leads.
      step() {
        const project = this.project;
        const locatorHash = this.queue[this.next++];
        const pkg = project.storedPackages.get(locatorHash);
        // An assertion: every locator queued was recorded from the project's
        // own workspaces or resolutions.
        if (pkg === undefined) throw new Error(`Assertion failed: Yarn resolved no package for a locator the walk reached (${locatorHash})`);
        const modules = linksOf(project, pkg, this.locations.get(locatorHash));
        if (modules === null) return;
        for (const descriptor of pkg.dependencies.values()) {
          const resolution = project.storedResolutions.get(descriptor.descriptorHash);
          // An assertion: a resolved project resolves every dependency.
          if (resolution === undefined) {
            throw new UsageError(`Yarn resolved no package for ${structUtils.prettyDescriptor(project.configuration, descriptor)}, a dependency of ${structUtils.prettyLocator(project.configuration, pkg)}`);
          }
          if (this.locations.has(resolution)) continue;
          const location = linkTarget(project, modules, structUtils.stringifyIdent(descriptor));
          if (location !== null) this.record(resolution, location);
        }
      }

      // Where the package is, or undefined when the walk does not find it on
      // disk.
      locate(locatorHash) {
        while (!this.locations.has(locatorHash) && this.next < this.queue.length) this.step();
        return this.locations.get(locatorHash);
      }

      // The package the location belongs to, as the pnpm linker answers it
      // (PnpmLinker.ts, `findPackageLocator`), over the store packages the
      // walk reached in place of its record of the ones it installed: the
      // one at the location or the nearest directory above it. (The pnpm
      // linker first tries the `node_modules/<name>` the location is
      // inside, which in this tree is the package at that directory, found
      // so too, or a link, which leads to its own location; so that step is
      // left out.) Workspaces and
      // `link:` directories are
      // not among them, so a location they own gives null, as do a store
      // directory the walk did not reach and a package's own directory asked
      // with the trailing slash Yarn asks with (Project.find,
      // `${packageCwd}/`), whose parent holds the package.
      locatorAt(location) {
        if (this.byLocation === null) {
          while (this.next < this.queue.length) this.step();
          this.byLocation = new Map();
          for (const [locatorHash, at] of this.locations) {
            const pkg = this.project.storedPackages.get(locatorHash);
            if (pkg.linkType === LinkType.HARD && this.project.tryWorkspaceByLocator(pkg) === null && !this.byLocation.has(at)) this.byLocation.set(at, pkg);
          }
        }
        let next = location;
        let current;
        do {
          current = next;
          next = ppath.dirname(current);
          const pkg = this.byLocation.get(current);
          if (pkg !== undefined) return pkg;
        } while (next !== current);
        return null;
      }
    }

    // The project resolved. Yarn asks which package owns a location while it
    // finds the project, before anything is resolved (Project.find, for a
    // directory that is no workspace's); the project is then left as it is
    // and a stand-in is read and resolved from the lockfile alone, through
    // the same published calls the run makes (`Project.find` at the root,
    // which asks no linker, and `resolveEverything` with `lockfileOnly`), so
    // that nothing Yarn holds is changed behind its back. Its locator hashes
    // are the project's.
    async function resolved(project) {
      if (project.storedPackages.size > 0) return project;
      const {project: standIn} = await Project.find(project.configuration, project.cwd);
      await standIn.resolveEverything({lockfileOnly: true, report: new ThrowReport()});
      return standIn;
    }

    const trees = new WeakMap();
    const treeOf = (project) => {
      let tree = trees.get(project);
      if (tree === undefined) {
        tree = resolved(project).then((view) => new Tree(view));
        trees.set(project, tree);
      }
      return tree;
    };

    const enabled = (project) => project.configuration.get("nodeLinker") === LINKER;

    class TreeLinker {
      getCustomDataKey() {
        return JSON.stringify({name: "RulesYarnTreeLinker", version: 1});
      }

      supportsPackage(pkg, opts) {
        return enabled(opts.project);
      }

      // A workspace, a peer instance of one included, is at its directory, as
      // Yarn's script API places a workspace (scriptUtils,
      // `initializePackageEnvironment`), with no walk. A package the walk
      // does not find on disk fails, as the pnpm linker
      // fails for one its record does not hold ("Couldn't find … in the
      // currently installed pnpm map"): the run's tree is the install's, so
      // a package missing from it is the install's tree not matching the
      // lockfile, never something to skip.
      async findPackageLocation(locator, opts) {
        // An assertion: Yarn asks only the linker that supports the package.
        if (!enabled(opts.project)) throw new Error(`Assertion failed: nodeLinker "${LINKER}" is not the one selected`);
        const workspace = opts.project.tryWorkspaceByLocator(locator);
        if (workspace !== null) return workspace.cwd;
        const location = (await treeOf(opts.project)).locate(locator.locatorHash);
        if (location === undefined) {
          throw new UsageError(`${structUtils.prettyLocator(opts.project.configuration, locator)} is not in the installed node_modules tree, which the run uses as the install laid it out; the tree does not match the lockfile, so fetch the install again`);
        }
        return location;
      }

      async findPackageLocator(location, opts) {
        if (!enabled(opts.project)) return null;
        return (await treeOf(opts.project)).locatorAt(location);
      }

      // Yarn makes an installer of every linker for any install
      // (Project.linkEverything), so this refuses every install while the
      // plugin is loaded, whichever linker is selected: the run's tree is
      // the install's, read-only, and the run has no network. With this
      // linker selected, `validateProject` refuses first (below).
      makeInstaller() {
        throw new UsageError(NO_INSTALL);
      }
    }

    class RunCommand extends BaseCommand {
      static paths = [["rules-yarn-run"]];

      workspaceDir = Option.String();
      scriptName = Option.String();
      args = Option.Proxy();

      async execute() {
        const configuration = await Configuration.find(this.context.cwd, this.context.plugins);
        const linker = configuration.get("nodeLinker");
        if (linker !== LINKER) throw new UsageError(`rules-yarn-run needs nodeLinker "${LINKER}", not "${linker}"`);
        const {project, workspace} = await Project.find(configuration, this.context.cwd);
        // Run from the workspace's own directory, as `yarn workspace <name>
        // run` runs, so that INIT_CWD and the project's starting directory
        // are the workspace's.
        const expected = ppath.resolve(project.cwd, npath.toPortablePath(this.workspaceDir));
        if (workspace === null || workspace.cwd !== expected || this.context.cwd !== expected) {
          throw new UsageError(`rules-yarn-run runs in the directory of the workspace it names: ${this.workspaceDir} is ${expected}, and it ran in ${this.context.cwd}, which is ${workspace === null ? "no workspace's directory" : `workspace ${workspace.relativeCwd}`}`);
        }
        await project.resolveEverything({lockfileOnly: true, report: new ThrowReport()});
        if (!scriptUtils.hasWorkspaceScript(workspace, this.scriptName)) {
          throw new UsageError(`${this.workspaceDir} has no script named ${this.scriptName}`);
        }
        return await scriptUtils.executeWorkspaceScript(workspace, this.scriptName, this.args, {
          stdin: this.context.stdin,
          stdout: this.context.stdout,
          stderr: this.context.stderr,
        });
      }
    }

    return {
      configuration: {
        [REACHED_ONLY]: {
          description: "For a run whose project has only the workspaces its own reaches, that project, and where to list the commands refused in it",
          type: SettingsType.SHAPE,
          properties: {
            project: {description: "The directory of the run's project", type: SettingsType.ABSOLUTE_PATH, default: null},
            refusals: {description: "The file to list the commands refused in it in", type: SettingsType.ABSOLUTE_PATH, default: null},
          },
        },
      },
      linkers: [TreeLinker],
      commands: [RunCommand],
      hooks: {
        // Yarn's first step of an install, before anything is resolved or
        // fetched (Project.install): with the run's linker selected, the
        // install is refused here, so that a script's `yarn install` fails
        // with this, not with whatever the read-only, offline tree makes
        // Yarn fail at first.
        validateProject(project, report) {
          if (enabled(project)) report.reportError(MessageName.UNNAMED, NO_INSTALL);
        },
      },
    };
  },
};
