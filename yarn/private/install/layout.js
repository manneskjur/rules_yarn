"use strict";
// Derives the installed layout from what rules_yarn's plugin reports of the
// install (plugin.cjs, `layoutOf`): each installed package's locator, its
// location as the linker that installed it gives it, its link type and its
// executables as Yarn reads them, and every dependency link the pnpm linker
// wrote, as it is on disk, under the `node_modules` of the root, of each
// workspace and beside each package. From it this produces:
//
// - `packages`: every location of a package Yarn installed from an archive
//   (link type HARD), which becomes a directory artifact;
// - `links`: every link to such a package, with its relative target;
// - `projectLinks`: links to a directory of the project — a workspace, or a
//   `link:` directory — held apart because their target is the project's own
//   files, which only the project rule (`yarn_project`) has;
// - `bins`: `.bin` entries for the direct dependencies of the root and of each
//   workspace, which the `pnpm` linker does not write;
// - `dependencies`: each direct dependency of the root and of each workspace
//   that is an installed package — named by its link — with every installed
//   package it reaches through the links and the `.bin` entries it was given,
//   each of which becomes a target holding only that part of the tree;
// - `scopes`: each scope among those dependencies, with its dependencies;
// - `locators`: each package location to its locator;
// - `installedAt`: each package location to where Yarn put the package, from
//   which its files are read.
//
// The locations are those `namePackages` gives, not the linker's own.
//
// All paths are relative to the directory the project is installed in.

const path = require("node:path").posix;

function insideProject(p, what) {
  const n = path.normalize(p);
  if (n === ".." || n.startsWith("../") || path.isAbsolute(n)) {
    throw new Error(`${what} points outside the project: ${p}`);
  }
  return n;
}

// The characters a Bazel target name may hold (site/en/concepts/labels.md at
// Bazel 8.3.0). A dependency's target is named after its link, so a link
// outside them would make the generated BUILD file fail to load, taking the
// install's other targets with it.
const TARGET_NAME = /^[A-Za-z0-9!%\-@^_"#$&'()*+,;<=>?[\]{|}~\/.]+$/;

const byString = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function deriveLayout(installed) {
  if (!installed || !Array.isArray(installed.packages) || !Array.isArray(installed.links)) {
    throw new Error("the plugin's layout has no packages or no links");
  }

  // Each location to the package installed there. A location holds one
  // package: two at one archive location would leave its contents undecided.
  const hard = new Map();
  const soft = new Set();
  const workspaces = new Set();
  for (const pkg of installed.packages) {
    const location = insideProject(pkg.location, `the location of ${pkg.locator}`);
    if (pkg.linkType === "HARD") {
      if (location === "." || !location.startsWith("node_modules/")) {
        throw new Error(`${pkg.locator} is installed at ${location}, which is not under node_modules`);
      }
      if (hard.has(location)) throw new Error(`${hard.get(location).locator} and ${pkg.locator} are both installed at ${location}`);
      hard.set(location, pkg);
    } else if (pkg.linkType === "SOFT") {
      soft.add(location);
      if (pkg.workspace) workspaces.add(location);
    } else {
      throw new Error(`${pkg.locator} has the link type ${pkg.linkType}, which is neither HARD nor SOFT`);
    }
  }

  const packages = [...hard.keys()].sort(byString);
  const links = [];
  const projectLinks = [];
  const bins = [];
  // A package location to the package locations it links.
  const linked = new Map();
  // A direct dependency's link to its package location and its `.bin`
  // entries.
  const direct = new Map();
  // Each workspace's `.bin` commands, so that the first by name keeps one.
  const commands = new Map();

  const sorted = [...installed.links].sort((a, b) => byString(a.path, b.path));
  for (const {owner: ownerText, name, path: linkText, target: targetText} of sorted) {
    const owner = insideProject(ownerText, `the owner of ${linkText}`);
    const linkPath = insideProject(linkText, "a link");
    const isScope = workspaces.has(owner);
    if (!isScope && !hard.has(owner)) {
      throw new Error(`${linkPath} belongs to ${owner}, which is neither a workspace nor an installed package`);
    }
    // A package name is `name` or `@scope/name`: two segments only with a
    // scope, a scope only with two.
    const segments = name.split("/");
    if (segments.some((s) => s === "" || s === "." || s === "..") || segments.length > 2
        || (segments.length === 2) !== segments[0].startsWith("@")) {
      throw new Error(`dependency name ${JSON.stringify(name)} of ${owner} is not a package name`);
    }
    const targetPath = insideProject(targetText, `dependency ${name} of ${owner}`);
    const target = path.relative(path.dirname(linkPath), targetPath);
    if (hard.has(targetPath)) {
      links.push({path: linkPath, target});
      if (isScope) {
        if (!TARGET_NAME.test(linkPath)) {
          throw new Error(`the link ${JSON.stringify(linkPath)} holds a character a Bazel target name cannot, so it cannot be given a target`);
        }
        direct.set(linkPath, {target: targetPath, bins: []});
      } else {
        if (!linked.has(owner)) linked.set(owner, []);
        linked.get(owner).push(targetPath);
      }
    } else if (soft.has(targetPath) && !targetPath.startsWith("node_modules/")) {
      projectLinks.push({path: linkPath, target, directory: targetPath});
      continue;
    } else {
      throw new Error(`dependency ${name} of ${owner} links to ${targetPath}, which is neither an installed package nor a directory of the project`);
    }

    // The root and each workspace get `.bin` entries for their direct
    // dependencies; an installed package's own dependencies' executables are
    // only needed by builds, which installation does not run.
    if (!isScope) continue;
    const modules = linkPath.slice(0, linkPath.length - name.length - 1);
    if (!commands.has(modules)) commands.set(modules, new Set());
    const own = commands.get(modules);
    const executables = hard.get(targetPath).bin || {};
    for (const command of Object.keys(executables).sort(byString)) {
      const file = executables[command];
      if (command === "" || command.includes("/") || command === "." || command === "..") {
        throw new Error(`package ${name} declares a bin named ${JSON.stringify(command)}, which is not a command name`);
      }
      if (typeof file !== "string" || path.isAbsolute(file)) {
        throw new Error(`package ${name} declares the bin ${command} at ${JSON.stringify(file)}, which is not inside the package`);
      }
      const normalized = path.normalize(file);
      if (normalized === ".." || normalized.startsWith("../")) {
        throw new Error(`package ${name} declares the bin ${command} at ${JSON.stringify(file)}, which is not inside the package`);
      }
      // Dependencies are visited in link order, so when two provide the same
      // command the first by name keeps it, the same way every time.
      if (own.has(command)) continue;
      own.add(command);
      bins.push({path: `${modules}/.bin/${command}`, target: `../${name}/${normalized}`});
      direct.get(linkPath).bins.push(`${modules}/.bin/${command}`);
    }
  }

  // Every package a direct dependency reaches, each once, so that a cycle
  // between packages ends where it closes.
  const dependencies = [];
  for (const [linkPath, {target, bins: own}] of [...direct].sort(([a], [b]) => byString(a, b))) {
    const reached = new Set();
    const pending = [target];
    while (pending.length > 0) {
      const dir = pending.pop();
      if (reached.has(dir)) continue;
      reached.add(dir);
      pending.push(...(linked.get(dir) || []));
    }
    dependencies.push({path: linkPath, packages: [...reached].sort(), bins: [...own].sort()});
  }

  const scopes = new Map();
  for (const {path: linkPath} of dependencies) {
    const scope = /^(.*node_modules\/@[^/]+)\/[^/]+$/.exec(linkPath);
    if (!scope) continue;
    if (!scopes.has(scope[1])) scopes.set(scope[1], []);
    scopes.get(scope[1]).push(linkPath);
  }

  return {
    packages, links, projectLinks, bins, dependencies,
    scopes: [...scopes].sort(([a], [b]) => byString(a, b)).map(([p, deps]) => ({path: p, dependencies: deps})),
    locators: Object.fromEntries(packages.map((location) => [location, hard.get(location).locator])),
    installedAt: Object.fromEntries(packages.map((location) => [location, hard.get(location).installedAt ?? location])),
    devirtualized: Object.fromEntries(packages.map((location) => [location, hard.get(location).devirtualized])),
  };
}

const STORED = /^(node_modules\/\.store\/[^/]+)\/./;

// The plugin's report with each package at `<store>/<slug>/node_modules/<name>`
// rather than Yarn's `<store>/<slug>/package`: tools read a package's name from
// its path, as the part after the last `node_modules`. The links Yarn writes
// beside a package are in that same `node_modules`, so everything a package
// finds there it still finds, and the package itself is where Yarn has a link
// to it, which is left out. A package whose own name is also that of a dependency
// which is another package, such as another version of itself, has that one's link
// there instead, so it stays where Yarn put it: yarn.lock alone decides which do.
function namePackages(installed) {
  const other = new Set(installed.links.filter(({owner, target}) => owner !== target).map(({owner, name}) => `${owner} ${name}`));
  const moved = new Map();
  for (const {locator, linkType, workspace, location, ident} of installed.packages) {
    if (linkType !== "HARD" || workspace) continue;
    const [, slug] = STORED.exec(location) ?? [];
    if (slug === undefined) throw new Error(`${locator} is installed at ${location}, not in a directory of node_modules/.store, where Yarn's pnpm linker puts one`);
    if (!other.has(`${location} ${ident}`)) moved.set(location, `${slug}/node_modules/${ident}`);
  }
  const at = (location) => moved.get(location) ?? location;
  return {
    ...installed,
    packages: installed.packages.map((pkg) => ({...pkg, location: at(pkg.location), installedAt: pkg.location})),
    links: installed.links.filter(({path: link, owner}) => moved.get(owner) !== link).map((link) => ({...link, owner: at(link.owner), target: at(link.target)})),
  };
}

module.exports = {deriveLayout, namePackages, TARGET_NAME};
