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
//   workspace is at its directory; any other package where Node.js would
//   find it from a package that depends on it, walking Yarn's resolved
//   dependency graph (`Package.dependencies` through
//   `project.storedResolutions`) out from the workspaces. It never installs.
// - A command, `yarn rules-yarn-run <workspace> <script> [args...]`, run
//   in the workspace's directory: it reads the project (`Project.find`),
//   resolves it from the lockfile alone (`Project.resolveEverything` with
//   `lockfileOnly`, which neither fetches nor writes) and runs the script
//   with `scriptUtils.executeWorkspaceScript`, the function `yarn run` itself
//   ends in for a workspace's script. It does not restore or write an install
//   state; a `yarn` a script runs does, as `yarn run` always does, at the
//   run's `installStatePath`.

// The `nodeLinker` value that selects this plugin's linker. A script that
// reads Yarn's configuration sees it (the README says so).
const LINKER = "rules-yarn-tree";

module.exports = {
  name: "@rules_yarn/plugin-run",
  LINKER,
  factory: (yarnRequire) => {
    const {BaseCommand} = yarnRequire("@yarnpkg/cli");
    const {Configuration, Project, ThrowReport, scriptUtils, structUtils} = yarnRequire("@yarnpkg/core");
    const {Filename, npath, ppath, xfs} = yarnRequire("@yarnpkg/fslib");
    const {Option, UsageError} = yarnRequire("clipanion");

    // Where a dependency named `name` of the package at `from` is, as Node.js
    // finds it: `<dir>/node_modules/<name>` for `from` and each directory
    // above it, nearest first, skipping a directory that is itself a
    // node_modules; never above the project's root, since nothing there is
    // the project's. The first entry found ends the search, as it ends
    // Node's: a link is the package at its target, resolved once and not
    // followed further, which is the location Yarn records for the package
    // (the pnpm linker's links lead to `<store>/<slug>/package`, and a link
    // to a workspace or a `link:` directory to that directory, none of them
    // real paths); a directory is the package itself. An entry whose target
    // is not on disk, or no entry at all, gives null.
    function dependencyDir(project, from, name) {
      for (let dir = from; ; dir = ppath.dirname(dir)) {
        if (ppath.basename(dir) !== Filename.nodeModules) {
          const entry = ppath.join(dir, Filename.nodeModules, name);
          let stat = null;
          try {
            stat = xfs.lstatSync(entry);
          } catch {
            stat = null;
          }
          if (stat !== null) {
            const location = stat.isSymbolicLink() ? ppath.resolve(ppath.dirname(entry), xfs.readlinkSync(entry)) : entry;
            return xfs.existsSync(location) ? location : null;
          }
        }
        if (dir === project.cwd || ppath.dirname(dir) === dir) return null;
      }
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
      // where Node.js finds it by its declared name, an alias's included
      // (an `npm:` alias is linked under its own name), and a workspace's
      // at the workspace's directory, to which its link leads.
      step() {
        const project = this.project;
        const locatorHash = this.queue[this.next++];
        const pkg = project.storedPackages.get(locatorHash);
        if (pkg === undefined) throw new Error(`Assertion failed: Yarn resolved no package for a locator the walk reached (${locatorHash})`);
        const from = this.locations.get(locatorHash);
        for (const descriptor of pkg.dependencies.values()) {
          const resolution = project.storedResolutions.get(descriptor.descriptorHash);
          if (resolution === undefined) {
            throw new UsageError(`Yarn resolved no package for ${structUtils.prettyDescriptor(project.configuration, descriptor)}, a dependency of ${structUtils.prettyLocator(project.configuration, pkg)}`);
          }
          if (this.locations.has(resolution)) continue;
          const location = dependencyDir(project, from, structUtils.stringifyIdent(descriptor));
          if (location !== null) this.record(resolution, location);
        }
      }

      // Where the package is, or undefined when the walk does not find it on
      // disk.
      locate(locatorHash) {
        while (!this.locations.has(locatorHash) && this.next < this.queue.length) this.step();
        return this.locations.get(locatorHash);
      }

      // The package the location belongs to: the one recorded there or at
      // the nearest directory above it, up to the project's root, where the
      // root workspace is; null outside the project, where nothing is
      // recorded (the install refuses a `link:` outside the project).
      locatorAt(location) {
        if (this.byLocation === null) {
          while (this.next < this.queue.length) this.step();
          this.byLocation = new Map();
          for (const [locatorHash, at] of this.locations) {
            if (!this.byLocation.has(at)) this.byLocation.set(at, this.project.storedPackages.get(locatorHash));
          }
        }
        // Yarn asks with a trailing slash (Project.find, `${packageCwd}/`).
        for (let dir = location.length > 1 ? location.replace(/\/+$/, "") : location; ; dir = ppath.dirname(dir)) {
          const pkg = this.byLocation.get(dir);
          if (pkg !== undefined) return pkg;
          if (dir === this.project.cwd || ppath.dirname(dir) === dir) return null;
        }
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
      // plugin is loaded: the run's tree is the install's, read-only, and
      // the run has no network.
      makeInstaller() {
        throw new UsageError(`rules_yarn's run plugin is loaded, so Yarn cannot install here: a package-script run uses the tree yarn.install laid out, as it is`);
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
      linkers: [TreeLinker],
      commands: [RunCommand],
    };
  },
};
