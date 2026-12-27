"use strict";
// Archives the `node_modules` directories Yarn's node-modules linker writes for
// chosen workspaces, for yarn_production_archive:
//
//   node offline_production.js @<arguments, one a line>
//
// It stages the project the install staged, with the manifests given in place
// of its own, fills Yarn's cache with the files the rule gives, runs `yarn workspaces
// focus` there from it, with the network, lifecycle scripts and every build off,
// and writes what it finds as a tar whose bytes depend on nothing else.

const fs = require("node:fs");
const {tmpdir} = require("node:os");
const path = require("node:path");
const {execFileSync, spawnSync} = require("node:child_process");
const {isDeepStrictEqual} = require("node:util");

const {readManifest, withoutInstallScripts} = require("./scripts.js");
const {holdTo, levelOf} = require("./unpack.js");

const DEPENDENCY_FIELDS = new Set(["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]);

function checkProjection(original, projection, relative) {
  for (const key of new Set([...Object.keys(original), ...Object.keys(projection)])) {
    if (isDeepStrictEqual(original[key], projection[key])) continue;
    if (DEPENDENCY_FIELDS.has(key) &&
        Object.entries(projection[key] ?? {}).every(([name, descriptor]) =>
          descriptor === original[key]?.[name])) continue;
    throw new Error(`Yarn manifest projection can only remove dependencies: ${relative}: ${key}`);
  }
}

// mtree uses octal escapes for whitespace, backslashes and non-ASCII bytes.
function escape(value) {
  return Array.from(Buffer.from(value), (byte) =>
    byte <= 32 || byte >= 127 || byte === 35 || byte === 92
      ? "\\" + byte.toString(8).padStart(3, "0")
      : String.fromCharCode(byte)).join("");
}

function archive(project, tar, output) {
  const entries = ["#mtree"];
  function add(relative) {
    const file = path.join(project, relative);
    const stat = fs.lstatSync(file);
    const name = escape("./" + relative);
    // One link each: bsdtar takes two files, or two links, that the disk gives
    // one inode for hard links of each other, and a remote worker's file system
    // may give one to two that are alike.
    const metadata = "uid=0 gid=0 time=0 nlink=1";
    if (stat.isSymbolicLink()) {
      const target = fs.readlinkSync(file);
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(relative), target));
      if (path.isAbsolute(target) || resolved === ".." || resolved.startsWith("../")) {
        throw new Error(`Yarn wrote a link outside the project: ${relative} -> ${target}`);
      }
      entries.push(`${name} type=link ${metadata} mode=0777 link=${escape(target)}`);
    } else if (stat.isDirectory()) {
      entries.push(`${name} type=dir ${metadata} mode=0755`);
      for (const name of fs.readdirSync(file).sort()) {
        if (![".yarn-state.yml", ".package-map.json"].includes(name) || !relative.endsWith("node_modules")) add(relative + "/" + name);
      }
    } else if (stat.isFile()) {
      const mode = stat.mode & 0o111 ? "0755" : "0644";
      entries.push(`${name} type=file ${metadata} mode=${mode} size=${stat.size} contents=${escape(relative)}`);
    } else {
      throw new Error(`Yarn wrote an unsupported archive entry: ${relative}`);
    }
  }

  function findInstalls(relative) {
    for (const entry of fs.readdirSync(path.join(project, relative), {withFileTypes: true}).sort((a, b) =>
      Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)))) {
      const name = relative ? relative + "/" + entry.name : entry.name;
      if (entry.name === "node_modules") add(name);
      else if (entry.isDirectory() && entry.name !== ".yarn") findInstalls(name);
    }
  }
  findInstalls("");
  const mtree = path.join(path.dirname(project), "dependencies.mtree");
  fs.writeFileSync(mtree, entries.join("\n") + "\n");
  execFileSync(tar, [
    "--format", "pax", "--options", "gzip:!timestamp,gzip:compression-level=1",
    "-czf", output, "@" + mtree,
  ], {cwd: project, stdio: "inherit"});
}

const ONE = {"--output": "output", "--yarn": "yarn", "--tar": "tar", "--plugin": "plugin", "--settings": "settings", "--os": "os", "--cpu": "cpu", "--libc": "libc"};
const MANY = {"--workspace": "workspaces", "--workspace-manifest": "workspaceManifests", "--project-plugin": "projectPlugins"};
const NAMED = {"--project": "project", "--manifest": "manifests", "--request": "requests"};

// The rule's arguments: files each as their own, so that Bazel can rewrite
// their paths.
function parseArguments([file, ...rest]) {
  if (rest.length > 0 || !file?.startsWith("@")) throw new Error("usage: offline_production.js @<arguments>");
  const lines = fs.readFileSync(file.slice(1), "utf8").split("\n").slice(0, -1);
  const options = {production: true, workspaces: [], workspaceManifests: [], projectPlugins: [], cache: [], unmade: [], project: {}, manifests: {}, requests: {}};
  while (lines.length > 0) {
    const flag = lines.shift();
    if (flag === "--development") options.production = false;
    else if (flag === "--cache") options.cache.push({file: lines.shift(), checksum: lines.shift()});
    else if (flag === "--unmade") options.unmade.push({locator: lines.shift(), why: lines.shift()});
    else if (Object.hasOwn(ONE, flag)) options[ONE[flag]] = lines.shift();
    else if (Object.hasOwn(MANY, flag)) options[MANY[flag]].push(lines.shift());
    else if (Object.hasOwn(NAMED, flag)) options[NAMED[flag]][lines.shift()] = lines.shift();
    else throw new Error(`unknown argument ${flag}`);
  }
  return options;
}

// Puts the files the rule gives in Yarn's cache, `directory`, each once its bytes
// are seen to be those yarn.lock records; the first that is not fails the
// archive before Yarn starts. Yarn checks them again as it reads them, but not
// one that is for some platforms only and optional for all its dependents in
// this run (Cache.ts and Project.ts, `conditionalLocators`).
//
// Copies, not links: Yarn opens a file of its cache two or three times and reads
// the whole of it each time, for its checksum if yarn.lock has one
// (`Cache.fetchPackageFromCache`), for its package.json (the linker's
// `installPackage`) and for its files (the linker's `finalizeInstall`). A remote
// worker may fetch an input each time it is opened, and here each is read once.
//
// As many at a time as Node.js has threads for its file API to wait on, since a
// remote worker may fetch each input only when it is read
// (offline_production.bzl, `_READERS`).
async function fillCache(files, directory) {
  const readers = Number(process.env.UV_THREADPOOL_SIZE);
  if (!Number.isInteger(readers) || readers < 1) throw new Error("the archive's action must set UV_THREADPOOL_SIZE");
  const waiting = [...files];
  const errors = [];
  await Promise.all(Array.from({length: readers}, async () => {
    while (waiting.length > 0 && errors.length === 0) {
      const {file, checksum} = waiting.shift();
      const name = path.basename(file);
      try {
        const zip = await fs.promises.readFile(file);
        if (checksum !== "none") {
          levelOf(checksum);
          holdTo(zip, checksum);
        }
        await fs.promises.writeFile(path.join(directory, name), zip, {flag: "wx"});
      } catch (e) {
        errors.push(new Error(`${name}: ${e.message}`));
      }
    }
  }));
  if (errors.length > 0) throw errors[0];
}

// What to say when Yarn failed for want of the files of packages whose patches do
// not apply, which the install found (plugin.cjs, `cacheGraph`), and of no
// other's: each one, and why. Else nothing, and what Yarn said is told.
function staleOf(stdout, unmade) {
  const missing = stdout.split("\n").filter((line) => line.includes("YN0056"));
  const wanted = (line, {locator}) => line.trimEnd().endsWith(`Cache entry required but missing for ${locator}`);
  if (!missing.every((line) => unmade.some((one) => wanted(line, one)))) return "";
  return unmade.filter((one) => missing.some((line) => wanted(line, one))).map(({locator, why}) => `the archive needs ${locator}, whose patch does not apply: ${why}`).join("\n");
}

async function prepare({output, yarn, tar, plugin, settings, os, cpu, libc, production, workspaces, workspaceManifests, projectPlugins, cache, unmade = [], project: files, manifests, requests}) {
  // Never beside the output: a remote worker may limit how many files an action
  // writes there (Buildbarn's `maximumFilePoolFileCount`), while a project's
  // dependencies can be hundreds of thousands. A worker that keeps the temporary
  // directory there too applies its limit all the same.
  const work = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "rules-yarn-archive-")));
  try {
    const project = path.join(work, "project");
    for (const directory of ["project", "cache", "home", "global", "tmp"]) fs.mkdirSync(path.join(work, directory), {recursive: true});
    await fillCache(cache, path.join(work, "cache"));
    for (const [relative, source] of Object.entries(files)) {
      if (relative.split("/").some((part) => part === "" || part === "." || part === "..")) {
        throw new Error(`Invalid staged path: ${relative}`);
      }
      const target = path.join(project, relative);
      const given = manifests[relative];
      if (given !== undefined) checkProjection(readManifest(source), readManifest(given), relative);
      fs.mkdirSync(path.dirname(target), {recursive: true});
      fs.copyFileSync(given ?? source, target);
      fs.chmodSync(target, 0o644);
    }
    for (const relative of workspaceManifests) withoutInstallScripts(path.join(project, relative));

    // The lockfile as given, for the plugin to hold every resolution to: Yarn
    // may write the project's own.
    const lockfile = path.join(work, "yarn.lock");
    fs.copyFileSync(path.join(project, "yarn.lock"), lockfile);
    const rcName = ".rules-yarn-production.yml";
    fs.copyFileSync(settings, path.join(work, rcName));
    const refused = path.join(work, "refused-requests.txt");
    const rc = {
      plugins: [{path: path.resolve(plugin)}, ...projectPlugins.map((p) => ({path: path.join(project, p)}))],
      rulesYarnLockfile: lockfile,
      enableNetwork: false,
      networkSettings: {},
      injectEnvironmentFiles: [],
      supportedArchitectures: {os: [os], cpu: [cpu], ...(libc === undefined ? {} : {libc: [libc]})},
    };
    if (projectPlugins.length > 0) {
      rc.rulesYarnRequests = path.join(work, "requests.json");
      fs.writeFileSync(refused, "");
      fs.writeFileSync(rc.rulesYarnRequests, JSON.stringify({
        loopback: null,
        served: Object.fromEntries(Object.entries(requests).map(([url, source]) => [url, path.resolve(source)])),
        refused,
        used: path.join(work, "used-requests.txt"),
      }));
    }
    fs.writeFileSync(path.join(project, rcName), JSON.stringify(rc));
    const result = spawnSync(process.execPath, [
      path.resolve(yarn), "workspaces", "focus",
      ...(production ? ["--production"] : []),
      ...(workspaces.length > 0 ? ["--", ...workspaces] : ["--all"]),
    ], {
      cwd: project,
      env: {
        PATH: path.dirname(process.execPath),
        HOME: path.join(work, "home"),
        TMPDIR: path.join(work, "tmp"),
        LC_ALL: "C",
        YARN_RC_FILENAME: rcName,
        YARN_GLOBAL_FOLDER: path.join(work, "global"),
        YARN_CACHE_FOLDER: path.join(work, "cache"),
        YARN_ENABLE_GLOBAL_CACHE: "false",
        YARN_ENABLE_MIRROR: "false",
        YARN_ENABLE_IMMUTABLE_CACHE: "true",
        YARN_CHECKSUM_BEHAVIOR: "throw",
        YARN_NODE_LINKER: "node-modules",
        YARN_ENABLE_SCRIPTS: "false",
        YARN_ENABLE_HARDENED_MODE: "false",
        YARN_ENABLE_TELEMETRY: "false",
        YARN_IGNORE_PATH: "1",
      },
      encoding: "utf8",
      maxBuffer: 1 << 28,
    });
    if (result.error) throw result.error;
    const asked = projectPlugins.length > 0 ? fs.readFileSync(refused, "utf8") : "";
    if (asked !== "") throw new Error(`A Yarn plugin of the project made a request the pin file does not record:\n${asked}${result.stdout}`);
    if (result.status !== 0) {
      const stale = staleOf(result.stdout, unmade);
      if (stale !== "") throw new Error(stale);
      // Yarn's code for a request the settings refuse, here of a package's
      // metadata and not of its tarball.
      const why = production && /YN0080.* Request to '[^']*(?<!\.tgz)'/.test(result.stdout) ? "\nYarn asked for a range yarn.lock does not hold: most likely that of a dependency that a dev dependency of the same workspace overrides, since a production focus drops devDependencies before resolving. Give both the same range." : "";
      const ended = result.signal ? `\nYarn was ended by ${result.signal}` : "";
      throw new Error(`Yarn could not lay out the dependencies:\n${result.stdout}${result.stderr}${ended}${why}`);
    }
    archive(project, path.resolve(tar), path.resolve(output));
  } finally {
    fs.rmSync(work, {recursive: true, force: true});
  }
}

if (require.main === module) {
  (async () => prepare(parseArguments(process.argv.slice(2))))().catch((e) => {
    process.stderr.write(`rules_yarn: ${e.message}\n`);
    process.exit(1);
  });
}
module.exports = {parseArguments, prepare, staleOf};
